import SwiftUI

struct CodeLibraryView: View {
    @Environment(AppState.self) private var appState

    @State private var config: StripeConfig?
    @State private var batches: [StripeBatchSummary] = []
    @State private var loading: Bool = true
    @State private var showNewBatchSheet: Bool = false
    @State private var selectedBatchDetail: StripeBatchDetail?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        EyebrowText(text: "Stripe Promotion Codes")
                        Text("Code Library")
                            .font(.largeTitle.weight(.semibold))
                    }
                    Spacer()
                    if let config {
                        PaperBadge(
                            text: config.configured ? (config.live == true ? "Live" : "Test") : "Not configured",
                            variant: config.configured ? .brand : .outline
                        )
                    }
                }

                if loading && batches.isEmpty {
                    ProgressView("Loading batches…")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 40)
                } else if batches.isEmpty {
                    Text("No Stripe code batches yet.")
                        .font(.subheadline)
                        .foregroundStyle(PaperTheme.mutedForeground)
                        .paperCard()
                } else {
                    ForEach(batches) { batch in
                        Button {
                            Task { await openBatch(batch.id) }
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Text(batch.name)
                                        .font(.headline)
                                        .foregroundStyle(PaperTheme.foreground)
                                    Spacer()
                                    PaperBadge(
                                        text: batch.status,
                                        variant: batch.status == "ready" ? .secondary : (batch.status == "failed" ? .destructive : .warning)
                                    )
                                }
                                HStack(spacing: 10) {
                                    Text("$\(batch.amountCents / 100)")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(PaperTheme.foreground)
                                    Text("· \(batch.generatedCount ?? batch.quantity)/\(batch.quantity) codes")
                                        .font(.caption)
                                        .foregroundStyle(PaperTheme.mutedForeground)
                                    if let eventName = batch.eventName {
                                        Text("· \(eventName)")
                                            .font(.caption)
                                            .foregroundStyle(PaperTheme.mutedDim)
                                            .lineLimit(1)
                                    }
                                }
                            }
                            .paperCard(padding: 14)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(20)
        }
        .background(PaperTheme.background)
        .refreshable { await load() }
        .navigationTitle("Code Library")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    showNewBatchSheet = true
                } label: {
                    Image(systemName: "plus")
                }
                .disabled(config?.configured != true)
            }
        }
        .sheet(isPresented: $showNewBatchSheet) {
            NewStripeBatchSheet(isLive: config?.live == true) {
                Task { await load() }
            }
        }
        .sheet(item: $selectedBatchDetail) { detail in
            BatchDetailSheet(detail: detail)
        }
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        async let cfg: StripeConfig? = try? appState.convex.query("stripeBatches:configuration")
        async let list: [StripeBatchSummary]? = try? appState.convex.query("stripeBatches:list")
        let (c, l) = await (cfg, list)
        config = c
        batches = l ?? []
    }

    private func openBatch(_ id: String) async {
        selectedBatchDetail = try? await appState.convex.query(
            "stripeBatches:get",
            args: ["batchId": .string(id)]
        )
    }
}

private struct BatchDetailSheet: View {
    let detail: StripeBatchDetail
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("Summary") {
                    LabeledContent("Amount", value: "$\(detail.amountCents / 100)")
                    LabeledContent("Quantity", value: "\(detail.quantity)")
                    LabeledContent("Prefix", value: detail.prefix)
                    LabeledContent("Status", value: detail.status)
                    if let eventName = detail.eventName {
                        LabeledContent("Event", value: eventName)
                    }
                }

                Section("Codes (\(detail.codes.count))") {
                    ForEach(detail.codes) { item in
                        HStack {
                            Text(item.code)
                                .font(.system(size: 14, design: .monospaced))
                            Spacer()
                            Button {
                                UIPasteboard.general.string = item.code
                            } label: {
                                Image(systemName: "doc.on.doc")
                                    .font(.caption)
                            }
                        }
                    }
                }
            }
            .navigationTitle(detail.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}

private struct NewStripeBatchSheet: View {
    let isLive: Bool
    let onCreated: () -> Void
    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss

    @State private var name: String = ""
    @State private var prefix: String = "DEVN"
    @State private var amountDollars: String = "500"
    @State private var quantity: String = "25"
    @State private var confirmLive: Bool = false
    @State private var requestId: String = UUID().uuidString
    @State private var saving: Bool = false
    @State private var errorMessage: String?

    private var parsedAmountDollars: Int? {
        guard let v = Int(amountDollars.trimmingCharacters(in: .whitespacesAndNewlines)), v > 0 else { return nil }
        return v
    }

    private var parsedQuantity: Int? {
        guard let v = Int(quantity.trimmingCharacters(in: .whitespacesAndNewlines)), v > 0 else { return nil }
        return v
    }

    private var isFormValid: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && parsedAmountDollars != nil
            && parsedQuantity != nil
            && (!isLive || confirmLive)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Batch parameters") {
                    TextField("Batch name", text: $name)
                        .onChange(of: name) { _, _ in requestId = UUID().uuidString }
                    TextField("Code prefix (1–4 letters)", text: $prefix)
                        .textInputAutocapitalization(.characters)
                        .onChange(of: prefix) { _, _ in requestId = UUID().uuidString }
                    TextField("Amount (USD)", text: $amountDollars)
                        .keyboardType(.numberPad)
                        .onChange(of: amountDollars) { _, _ in requestId = UUID().uuidString }
                    TextField("Quantity", text: $quantity)
                        .keyboardType(.numberPad)
                        .onChange(of: quantity) { _, _ in requestId = UUID().uuidString }
                    if isLive {
                        Toggle("Confirm creating LIVE Stripe codes", isOn: $confirmLive)
                    }
                }
                if let errorMessage {
                    Section {
                        Text(errorMessage).foregroundStyle(PaperTheme.destructive).font(.footnote)
                    }
                }
            }
            .navigationTitle("Generate Codes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        Task { await create() }
                    }
                    .disabled(saving || !isFormValid)
                }
            }
        }
    }

    private func create() async {
        guard let dollars = parsedAmountDollars, let qty = parsedQuantity else {
            errorMessage = "Enter a valid USD amount and quantity."
            return
        }
        saving = true
        errorMessage = nil
        defer { saving = false }
        var args: [String: JSONValue] = [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "amountCents": .int(dollars * 100),
            "quantity": .int(qty),
            "expectedLive": .bool(isLive),
            "confirmLive": .bool(isLive ? confirmLive : false),
            "requestId": .string(requestId),
        ]
        let trimmedPrefix = prefix.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedPrefix.isEmpty {
            args["codePrefix"] = .string(trimmedPrefix)
        }
        do {
            try await appState.convex.mutationVoid("stripeBatches:create", args: args)
            appState.showToast("Batch generation started", kind: .success)
            onCreated()
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
