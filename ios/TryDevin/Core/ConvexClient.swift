import Foundation

enum ConvexClientError: LocalizedError, Sendable {
    case invalidResponse
    case httpError(Int, String)
    case serverError(String)
    case decodingError(String)
    case networkError(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse:
            return "Invalid response from server."
        case .httpError(let code, let body):
            return body.isEmpty ? "Server returned HTTP \(code)." : body
        case .serverError(let msg):
            return msg
        case .decodingError(let msg):
            return "Could not decode response: \(msg)"
        case .networkError(let msg):
            return msg
        }
    }

    var isTransient: Bool {
        switch self {
        case .httpError(let code, _):
            return code >= 500 || code == 429 || code == 408
        case .networkError:
            return true
        case .serverError(let msg):
            let lower = msg.lowercased()
            return lower.contains("conflict") || lower.contains("timeout") || lower.contains("temporarily")
        default:
            return false
        }
    }
}

/// Arbitrary JSON value wrapper for passing heterogeneous Convex arguments.
enum JSONValue: Codable, Sendable, Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let i = try? container.decode(Int.self) {
            self = .int(i)
        } else if let d = try? container.decode(Double.self) {
            self = .double(d)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let arr = try? container.decode([JSONValue].self) {
            self = .array(arr)
        } else if let obj = try? container.decode([String: JSONValue].self) {
            self = .object(obj)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let b): try container.encode(b)
        case .int(let i): try container.encode(i)
        case .double(let d): try container.encode(d)
        case .string(let s): try container.encode(s)
        case .array(let arr): try container.encode(arr)
        case .object(let obj): try container.encode(obj)
        }
    }
}

private struct ConvexRequestBody: Encodable {
    let path: String
    let args: [String: JSONValue]
    let format: String = "json"
}

private struct ConvexEnvelope<T: Decodable>: Decodable {
    let status: String
    let value: T?
    let errorMessage: String?
    let errorData: JSONValue?
}

struct EmptyConvexResult: Decodable, Sendable {}

/// Native HTTP client for the TryDevin Convex backend (`/api/query`, `/api/mutation`, `/api/action`).
final class ConvexClient: @unchecked Sendable {
    let baseURL: URL
    private let session: URLSession
    private let tokenProvider: @Sendable () async -> String?

    init(
        baseURL: URL = AppConfig.current.convexURL,
        session: URLSession = .shared,
        tokenProvider: @escaping @Sendable () async -> String?
    ) {
        self.baseURL = baseURL
        self.session = session
        self.tokenProvider = tokenProvider
    }

    func query<T: Decodable>(
        _ path: String,
        args: [String: JSONValue] = [:]
    ) async throws -> T {
        try await execute(endpoint: "api/query", path: path, args: args, retries: 1)
    }

    func mutation<T: Decodable>(
        _ path: String,
        args: [String: JSONValue] = [:],
        retries: Int = 0
    ) async throws -> T {
        try await execute(endpoint: "api/mutation", path: path, args: args, retries: retries)
    }

    func mutationVoid(
        _ path: String,
        args: [String: JSONValue] = [:]
    ) async throws {
        let _: JSONValue = try await execute(endpoint: "api/mutation", path: path, args: args, retries: 0)
    }

    func action<T: Decodable>(
        _ path: String,
        args: [String: JSONValue] = [:]
    ) async throws -> T {
        try await execute(endpoint: "api/action", path: path, args: args, retries: 0)
    }

    private func execute<T: Decodable>(
        endpoint: String,
        path: String,
        args: [String: JSONValue],
        retries: Int
    ) async throws -> T {
        var attempt = 0
        while true {
            do {
                return try await performOnce(endpoint: endpoint, path: path, args: args)
            } catch let err as ConvexClientError where err.isTransient && attempt < retries {
                attempt += 1
                try? await Task.sleep(for: .milliseconds(350 * attempt))
            }
        }
    }

    private func performOnce<T: Decodable>(
        endpoint: String,
        path: String,
        args: [String: JSONValue]
    ) async throws -> T {
        let url = baseURL.appendingPathComponent(endpoint)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 25

        if let token = await tokenProvider() {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let body = ConvexRequestBody(path: path, args: args)
        request.httpBody = try JSONEncoder().encode(body)

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw ConvexClientError.networkError(error.localizedDescription)
        }

        guard let http = response as? HTTPURLResponse else {
            throw ConvexClientError.invalidResponse
        }

        guard (200..<300).contains(http.statusCode) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw ConvexClientError.httpError(http.statusCode, text)
        }

        let decoder = JSONDecoder()
        let envelope: ConvexEnvelope<T>
        do {
            envelope = try decoder.decode(ConvexEnvelope<T>.self, from: data)
        } catch {
            // Check if it was an error envelope when T is non-optional
            if let errEnv = try? decoder.decode(ConvexEnvelope<JSONValue>.self, from: data),
               errEnv.status == "error" {
                throw ConvexClientError.serverError(cleanConvexError(errEnv))
            }
            throw ConvexClientError.decodingError("\(path): \(error.localizedDescription)")
        }

        if envelope.status == "error" {
            throw ConvexClientError.serverError(cleanConvexError(envelope))
        }

        if let value = envelope.value {
            return value
        }

        // Handle Optional<U> when Convex returns `"value": null`
        if let nilValue = Optional<Any>.none as? T {
            return nilValue
        }

        // Handle JSONValue.null
        if let nullJSON = JSONValue.null as? T {
            return nullJSON
        }

        throw ConvexClientError.decodingError("\(path): missing value in success response")
    }

    private func cleanConvexError<T>(_ env: ConvexEnvelope<T>) -> String {
        if case .string(let s) = env.errorData, !s.isEmpty {
            return s
        }
        guard let raw = env.errorMessage, !raw.isEmpty else {
            return "Something went wrong. Please try again."
        }
        // Strip Convex's verbose prefix like "[CONVEX M(events:create)] Uncaught Error: ..."
        if let range = raw.range(of: "Uncaught Error: ") {
            let tail = String(raw[range.upperBound...])
            return tail.components(separatedBy: "\n").first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? tail
        }
        if let range = raw.range(of: "Uncaught ConvexError: ") {
            let tail = String(raw[range.upperBound...])
            return tail.components(separatedBy: "\n").first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? tail
        }
        return raw.components(separatedBy: "\n").first ?? raw
    }
}
