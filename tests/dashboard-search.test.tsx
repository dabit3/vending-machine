import type { ChangeEventHandler } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import AdminDashboard from "../app/admin/page";

type Effect = () => void | (() => void);
const state = vi.hoisted(() => ({
  values: [] as string[],
  index: 0,
  effects: [] as Effect[],
  onChange: undefined as ChangeEventHandler<HTMLInputElement> | undefined,
  lookup: vi.fn(),
}));

// Keep the dashboard's text inputs between server renders, without a browser.
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      if (typeof initial !== "string") return react.useState(initial);
      const i = state.index++;
      return [
        state.values[i] ?? initial,
        (next: string) => {
          state.values[i] = next;
        },
      ];
    },
    useEffect(effect: Effect) {
      state.effects.push(effect);
    },
  };
});
vi.mock("@/components/ui/input-group", async (original) => ({
  ...(await original<typeof import("../components/ui/input-group")>()),
  InputGroupInput: ({ onChange }: React.ComponentProps<"input">) => {
    state.onChange = onChange;
    return null;
  },
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    if (getFunctionName(ref) === "admins:accessLevel")
      return { isGlobalAdmin: true };
    if (getFunctionName(ref) === "events:listManaged")
      return [{ _id: "conf", name: "Conference", slug: "conf" }];
    if (getFunctionName(ref) === "events:searchByAttendee")
      return state.lookup(args);
  },
  useQueries: () => ({}),
  useMutation: () => ({ withOptimisticUpdate: vi.fn() }),
}));

let cleanup: ReturnType<Effect>[] = [];
function render() {
  cleanup.forEach((fn) => fn?.());
  state.index = 0;
  state.effects = [];
  const html = renderToStaticMarkup(<AdminDashboard />);
  cleanup = state.effects.map((effect) => effect());
  return html;
}

function change(value: string) {
  state.onChange!({ target: { value } } as React.ChangeEvent<HTMLInputElement>);
  return render();
}

afterEach(() => {
  cleanup.forEach((fn) => fn?.());
  cleanup = [];
  state.values = [];
  state.lookup.mockReset();
  vi.useRealTimers();
});

test("entering an email finds an unclaimed registration without submitting", () => {
  vi.useFakeTimers();
  state.lookup.mockReturnValue({
    key: "guest123@example.com",
    results: [
      { _id: "conf", name: "Conference", slug: "conf", participant: true },
    ],
  });
  render();
  expect(change("  Guest123@Example.com ")).not.toContain("No events match");
  vi.runAllTimers();
  const html = render();
  expect(state.lookup).toHaveBeenCalledWith({ query: "guest123@example.com" });
  expect(html).toContain('href="/admin/events/conf"');
  expect(html).toContain("On the list, not claimed");
  expect(change("guest123@")).not.toContain("On the list, not claimed");
});

test("event filtering stays local and clearing cancels a pending search", () => {
  vi.useFakeTimers();
  render();
  expect(change("feren")).toContain("Conference");
  change("guest123@example.com");
  change("");
  vi.runAllTimers();
  expect(render()).not.toContain("Events for");
  expect(state.lookup).not.toHaveBeenCalled();
});

test("quick edits only look up the latest email and show the stored alias", () => {
  vi.useFakeTimers();
  state.lookup.mockReturnValue({
    key: "guest@example.com",
    results: [
      {
        _id: "conf",
        name: "Conference",
        slug: "conf",
        participant: true,
        matchedEmail: "guest+conf@example.com",
      },
    ],
  });
  render();
  change("previous@example.com");
  change("guest@example.com");
  expect(state.lookup).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(render()).toContain("guest+conf@example.com");
  expect(state.lookup).toHaveBeenCalledExactlyOnceWith({
    query: "guest@example.com",
  });
});
