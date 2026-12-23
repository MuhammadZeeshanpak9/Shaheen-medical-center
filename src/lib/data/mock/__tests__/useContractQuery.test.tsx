// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { Result } from "@/lib/data/contract";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({
  fetcher,
  queryKey,
  onRender,
}: {
  fetcher: () => Promise<Result<{ value: number }>>;
  queryKey?: string;
  onRender: (data: { value: number } | null) => void;
}) {
  const { data, loading, error, refreshError } = useContractQuery(fetcher, queryKey !== undefined ? { queryKey } : undefined);
  onRender(data);
  return (
    <div>
      <span data-testid="value">{data ? data.value : "none"}</span>
      <span data-testid="loading">{String(loading)}</span>
      <span data-testid="error">{error ?? "none"}</span>
      <span data-testid="refreshError">{refreshError ?? "none"}</span>
    </div>
  );
}

describe("useContractQuery (Addendum 22, item 1b — identity-preserving refetch)", () => {
  it("a refetch with deeply-equal content keeps the SAME data object identity (no needless re-render downstream)", async () => {
    vi.useFakeTimers();
    let lastSeenData: { value: number } | null = null;
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => ({ ok: true, data: { value: 42 } }));
    render(<Harness fetcher={fetcher} onRender={(d) => (lastSeenData = d)} />);
    // Flush the initial mount-triggered fetch (a real microtask, even under
    // fake timers — advancing 0ms still lets pending microtasks settle).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("value")).toHaveTextContent("42");
    const dataAfterFirstLoad = lastSeenData;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // The poll fired (fetcher called again)...
    expect(fetcher).toHaveBeenCalledTimes(2);
    // ...but since the content is identical, setData's prev-identity
    // short-circuit means the SAME object reference is kept, not a fresh
    // one — this is what lets a consumer's effect keyed on `data` avoid
    // re-firing for a no-op poll.
    expect(lastSeenData).toBe(dataAfterFirstLoad);
  });

  it("a refetch with changed content DOES produce a new render with the new value", async () => {
    vi.useFakeTimers();
    let call = 0;
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => {
      call += 1;
      return { ok: true, data: { value: call === 1 ? 42 : 99 } };
    });
    render(<Harness fetcher={fetcher} onRender={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("value")).toHaveTextContent("42");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.getByTestId("value")).toHaveTextContent("99");
  });
});

describe("useContractQuery (Addendum 22, item 1c — queryKey forces an immediate reset-and-refetch)", () => {
  it("switching queryKey resets data to null and refetches immediately, without waiting for the next poll", async () => {
    const dataByKey: Record<string, number> = { a: 1, b: 2 };
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => ({ ok: true, data: { value: dataByKey[currentKey] } }));
    let currentKey = "a";

    function Wrapper({ k }: { k: string }) {
      currentKey = k;
      return <Harness fetcher={fetcher} queryKey={k} onRender={() => {}} />;
    }

    const { rerender } = render(<Wrapper k="a" />);
    await screen.findByText("1");

    rerender(<Wrapper k="b" />);
    // Must never show record A's stale value for record B's key, even
    // momentarily — data resets to null (shown as "none") before the new
    // fetch resolves, then updates to the new record's own value.
    await screen.findByText("2");
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });
});

describe("useContractQuery (Addendum 22, item 1d — a transient poll failure never nukes an open form)", () => {
  it("keeps serving last-good data and surfaces refreshError (not the blocking error) when a later poll fails", async () => {
    vi.useFakeTimers();
    let call = 0;
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => {
      call += 1;
      if (call === 1) return { ok: true, data: { value: 7 } };
      return { ok: false, code: "UNKNOWN_ERROR", message: "network blip" };
    });
    render(<Harness fetcher={fetcher} onRender={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("value")).toHaveTextContent("7");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // Data is still the last good value — not replaced by an error screen.
    expect(screen.getByTestId("value")).toHaveTextContent("7");
    expect(screen.getByTestId("error")).toHaveTextContent("none");
    expect(screen.getByTestId("refreshError")).toHaveTextContent("network blip");
  });

  it("surfaces the blocking error (not refreshError) when the very FIRST load fails", async () => {
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => ({ ok: false, code: "UNKNOWN_ERROR", message: "first load failed" }));
    render(<Harness fetcher={fetcher} onRender={() => {}} />);
    await screen.findByText("first load failed");
    expect(screen.getByTestId("value")).toHaveTextContent("none");
  });
});

describe("useContractQuery (Addendum 27: enabled: false skips fetch/poll/subscribe entirely)", () => {
  it("never calls the fetcher, never polls, and reports loading forever when enabled is false", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => ({ ok: true, data: { value: 1 } }));

    function Harness2() {
      const { data, loading } = useContractQuery(fetcher, { enabled: false });
      return (
        <div>
          <span data-testid="value">{data ? data.value : "none"}</span>
          <span data-testid="loading">{String(loading)}</span>
        </div>
      );
    }

    render(<Harness2 />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByTestId("value")).toHaveTextContent("none");
    expect(screen.getByTestId("loading")).toHaveTextContent("true");
  });

  it("never opens a realtime subscription when enabled is false, even with a realtimeScope given", async () => {
    const subscribe = vi.fn(() => vi.fn());
    vi.doMock("../../supabase/realtime", () => ({ subscribeToVisitEvents: subscribe }));
    vi.resetModules();
    const { useContractQuery: freshUseContractQuery } = await import("@/lib/data/mock/useContractQuery");
    const fetcher = vi.fn(async (): Promise<Result<{ value: number }>> => ({ ok: true, data: { value: 1 } }));

    function Harness3() {
      freshUseContractQuery(fetcher, { enabled: false, realtimeScope: { userId: "", role: "doctor" } });
      return null;
    }

    render(<Harness3 />);
    await act(async () => {});
    expect(subscribe).not.toHaveBeenCalled();
    vi.doUnmock("../../supabase/realtime");
  });
});

describe("useContractQuery (Addendum 18, item 7 — late-response guard)", () => {
  it("a slower, earlier request resolving AFTER a newer one never overwrites the newer result", async () => {
    // Two overlapping requests that resolve out of order: the first call
    // (triggered by queryKey "a") resolves only after the second call
    // (triggered by switching to queryKey "b") has already resolved and set
    // data. Without the request-id guard, the stale first response would
    // win the race and silently overwrite record B's correct value.
    let resolveFirst!: (value: Result<{ value: number }>) => void;
    let callCount = 0;
    const fetcher = vi.fn((): Promise<Result<{ value: number }>> => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ ok: true, data: { value: 2 } });
    });

    function Wrapper({ k }: { k: string }) {
      return <Harness fetcher={fetcher} queryKey={k} onRender={() => {}} />;
    }

    const { rerender } = render(<Wrapper k="a" />);
    // First request is in flight (never resolved yet).
    expect(fetcher).toHaveBeenCalledTimes(1);

    rerender(<Wrapper k="b" />);
    // queryKey change resets data and fires the second, faster request.
    await screen.findByText("2");

    // Now let the FIRST (stale) request resolve, after the second already won.
    await act(async () => {
      resolveFirst({ ok: true, data: { value: 1 } });
    });

    // The stale response must be discarded — value 2 (from the later,
    // current request) must still be showing, never overwritten back to 1.
    expect(screen.getByTestId("value")).toHaveTextContent("2");
  });
});
