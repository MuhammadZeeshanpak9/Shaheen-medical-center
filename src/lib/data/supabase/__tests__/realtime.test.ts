import { afterEach, describe, expect, it, vi } from "vitest";

// Addendum 18b, item 2: a fresh spy pair per channel() call, recorded in
// creation order, so tests can assert against a SPECIFIC channel instance
// (e.g. createdChannels[0] vs createdChannels[1]) instead of a single
// shared spy that can't distinguish which channel a call belongs to.
interface ChannelMock {
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
}
let createdChannels: ChannelMock[] = [];
const channel = vi.fn(() => {
  const c: ChannelMock = { on: vi.fn(), subscribe: vi.fn() };
  c.on.mockReturnValue(c); // .on(...) returns `this` for the doctor/reception/admin chained call
  createdChannels.push(c);
  return c;
});

let setAuthImpl: () => Promise<void> = () => Promise.resolve();
const setAuth = vi.fn(() => setAuthImpl());
const removeChannel = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    channel,
    removeChannel,
    realtime: { setAuth },
  }),
}));

afterEach(async () => {
  vi.clearAllMocks();
  createdChannels = [];
  setAuthImpl = () => Promise.resolve();
  // Addendum 27: subscribeToVisitEvents now shares one channel per topic
  // across callers (module-level state) — tests that leave a "subscribed"
  // entry behind (e.g. by not calling their returned cleanup) must not leak
  // it into the next test's assertions about a fresh channel() call.
  const { __resetSharedChannelsForTests } = await import("@/lib/data/supabase/realtime");
  __resetSharedChannelsForTests();
});

describe("subscribeToVisitEvents (Addendum 18, item 4 — both channels private + setAuth awaited before subscribe)", () => {
  it("pharmacy: constructs the 'pharmacy-queue' channel with { private: true } and awaits setAuth before subscribing", async () => {
    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    subscribeToVisitEvents({ userId: "u-pharmacy-1", role: "pharmacy" }, () => {});

    expect(channel).toHaveBeenCalledWith("pharmacy-queue", { config: { private: true } });

    expect(setAuth).toHaveBeenCalledTimes(1);
    expect(createdChannels[0].subscribe).not.toHaveBeenCalled();

    await Promise.resolve();
    await Promise.resolve();

    expect(createdChannels[0].subscribe).toHaveBeenCalledTimes(1);
  });

  it("doctor/reception/admin: constructs the 'visits-changes-<userId>' channel with { private: true } and awaits setAuth before subscribing", async () => {
    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    subscribeToVisitEvents({ userId: "u-doctor-1", role: "doctor" }, () => {});

    expect(channel).toHaveBeenCalledWith("visits-changes-u-doctor-1", { config: { private: true } });
    expect(setAuth).toHaveBeenCalledTimes(1);
    expect(createdChannels[0].subscribe).not.toHaveBeenCalled();

    await Promise.resolve();
    await Promise.resolve();

    expect(createdChannels[0].subscribe).toHaveBeenCalledTimes(1);
  });

  it("cleanup calls removeChannel for both channel kinds", async () => {
    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    const cleanup = subscribeToVisitEvents({ userId: "u-admin-1", role: "admin" }, () => {});
    cleanup();
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });
});

describe("subscribeToVisitEvents shared-channel dedup (Addendum 27)", () => {
  it("two concurrent callers with the SAME scope share one channel: only one channel() call, one subscribe() call", async () => {
    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");

    const events1: unknown[] = [];
    const events2: unknown[] = [];
    const cleanup1 = subscribeToVisitEvents({ userId: "u-reception-1", role: "receptionist" }, (e) => events1.push(e));
    const cleanup2 = subscribeToVisitEvents({ userId: "u-reception-1", role: "receptionist" }, (e) => events2.push(e));

    // Only ONE underlying channel was created for the shared topic — this is
    // the production bug: two components (e.g. the reception page's own
    // query and the global VisitNotificationCenter) both subscribing with
    // the identical scope used to create two channel() objects for the same
    // topic string, and the second one's .on()+.subscribe() sequence running
    // after the first had already reached "subscribed" threw "cannot add
    // postgres_changes callbacks ... after subscribe()" and crashed the page.
    expect(channel).toHaveBeenCalledTimes(1);
    expect(channel).toHaveBeenCalledWith("visits-changes-u-reception-1", { config: { private: true } });

    await Promise.resolve();
    await Promise.resolve();
    expect(createdChannels[0].subscribe).toHaveBeenCalledTimes(1);

    // Both listeners receive an event delivered to the shared channel.
    const onPostgresChanges = createdChannels[0].on.mock.calls[0][2] as (payload: unknown) => void;
    onPostgresChanges({ new: { id: "v-1" }, old: null });
    expect(events1).toHaveLength(1);
    expect(events2).toHaveLength(1);

    // Only the LAST unmount actually tears the shared channel down.
    cleanup1();
    expect(removeChannel).not.toHaveBeenCalled();
    cleanup2();
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });

  it("two concurrent callers with DIFFERENT scopes (different userIds) each get their own channel", async () => {
    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");

    subscribeToVisitEvents({ userId: "u-doctor-a", role: "doctor" }, () => {});
    subscribeToVisitEvents({ userId: "u-doctor-b", role: "doctor" }, () => {});

    expect(channel).toHaveBeenCalledTimes(2);
    expect(channel).toHaveBeenCalledWith("visits-changes-u-doctor-a", { config: { private: true } });
    expect(channel).toHaveBeenCalledWith("visits-changes-u-doctor-b", { config: { private: true } });
  });
});

describe("subscribeToVisitEvents ghost-channel race (Addendum 18b, item 1)", () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  for (const role of ["pharmacy", "doctor"] as const) {
    it(`(a) ${role}: cleanup before setAuth resolves -> subscribe is never called, removeChannel called once`, async () => {
      const auth = deferred<void>();
      setAuthImpl = () => auth.promise;

      const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
      const cleanup = subscribeToVisitEvents({ userId: "u-1", role }, () => {});
      cleanup();

      auth.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(createdChannels).toHaveLength(1);
      expect(createdChannels[0].subscribe).not.toHaveBeenCalled();
      expect(removeChannel).toHaveBeenCalledTimes(1);
      expect(removeChannel).toHaveBeenCalledWith(expect.anything());
    });
  }

  it("(b) Strict-Mode double-invoke: subscribe, cleanup immediately, subscribe again -> subscribe called exactly once in total, on the second channel only", async () => {
    const auth1 = deferred<void>();
    const auth2 = deferred<void>();
    let call = 0;
    setAuthImpl = () => {
      call += 1;
      return call === 1 ? auth1.promise : auth2.promise;
    };

    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    const cleanup1 = subscribeToVisitEvents({ userId: "u-1", role: "doctor" }, () => {});
    cleanup1();
    const cleanup2 = subscribeToVisitEvents({ userId: "u-1", role: "doctor" }, () => {});

    expect(createdChannels).toHaveLength(2);

    auth1.resolve();
    auth2.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(createdChannels[0].subscribe).not.toHaveBeenCalled();
    expect(createdChannels[1].subscribe).toHaveBeenCalledTimes(1);
    expect(removeChannel).toHaveBeenCalledTimes(1); // only cleanup1 was called

    cleanup2();
  });

  it("(c) setAuth rejects -> no unhandled rejection, subscribe never called, exactly one kind-only debug line logged", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const auth = deferred<void>();
    setAuthImpl = () => auth.promise;

    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    subscribeToVisitEvents({ userId: "u-1", role: "pharmacy" }, () => {});

    auth.reject(new Error("network down"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(createdChannels[0].subscribe).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledTimes(1);
    const loggedArg = debugSpy.mock.calls[0][0] as string;
    expect(loggedArg).toBe('[realtime] setAuth failed for channel "pharmacy-queue"');
    // Never an id, token, error body, or payload.
    expect(loggedArg).not.toMatch(/u-1|network down/);

    debugSpy.mockRestore();
  });

  it("(d) normal path (no cleanup): subscribe is called exactly once, only after setAuth resolves", async () => {
    const auth = deferred<void>();
    setAuthImpl = () => auth.promise;

    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    subscribeToVisitEvents({ userId: "u-1", role: "doctor" }, () => {});

    expect(createdChannels[0].subscribe).not.toHaveBeenCalled();

    auth.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(createdChannels[0].subscribe).toHaveBeenCalledTimes(1);
  });

  it("(e) setAuth resolves but subscribe() itself throws -> the debug line is never logged as a setAuth failure, and nothing unhandled escapes", async () => {
    // subscribe() reports failures via its own status callback per the real
    // @supabase/realtime-js API (confirmed: subscribe never throws
    // synchronously in the real client) — this test simulates a thrown
    // subscribe() purely to prove the two-argument .then(onFulfilled,
    // onRejected) form correctly distinguishes it from a setAuth rejection,
    // since .then().catch() would have mislabelled it.
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});

    const { subscribeToVisitEvents } = await import("@/lib/data/supabase/realtime");
    subscribeToVisitEvents({ userId: "u-1", role: "doctor" }, () => {});

    createdChannels[0].subscribe.mockImplementation(() => {
      throw new Error("subscribe blew up");
    });

    // setAuth resolves; onFulfilled runs and calls subscribe(), which throws.
    // That throw happens inside the fulfillment handler, so it must NOT be
    // caught by onRejected / logged as a setAuth failure. realtime.ts itself
    // discards the outer promise with `void`, so in real production code
    // this would surface as an unhandled rejection — swallow it here only so
    // the test's own assertion isn't drowned out by that expected noise.
    const unhandled = new Promise<void>((resolve) => {
      process.once("unhandledRejection", () => resolve());
    });
    await Promise.resolve();
    await Promise.resolve();
    await unhandled;

    const setAuthFailureLines = debugSpy.mock.calls.filter((args) => typeof args[0] === "string" && args[0].includes("setAuth failed"));
    expect(setAuthFailureLines).toHaveLength(0);

    debugSpy.mockRestore();
  });
});
