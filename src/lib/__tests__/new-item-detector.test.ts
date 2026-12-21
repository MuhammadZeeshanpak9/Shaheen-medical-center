import { describe, expect, it } from "vitest";
import { createDetectionState, detectNewIds } from "@/lib/new-item-detector";

describe("new-item-detector (Addendum 23, Stage 3.5)", () => {
  it("does not flag items present on the first load", () => {
    const state = createDetectionState();
    const newIds = detectNewIds(state, ["v1", "v2", "v3"]);
    expect(newIds).toEqual([]);
  });

  it("flags ids that appear after the initial load", () => {
    const state = createDetectionState();
    detectNewIds(state, ["v1", "v2"]);
    const newIds = detectNewIds(state, ["v1", "v2", "v3"]);
    expect(newIds).toEqual(["v3"]);
  });

  it("does not re-flag an id that was already seen", () => {
    const state = createDetectionState();
    detectNewIds(state, ["v1"]);
    detectNewIds(state, ["v1", "v2"]);
    const newIds = detectNewIds(state, ["v1", "v2"]);
    expect(newIds).toEqual([]);
  });

  it("handles an empty initial list then later arrivals", () => {
    const state = createDetectionState();
    expect(detectNewIds(state, [])).toEqual([]);
    expect(detectNewIds(state, ["v1"])).toEqual(["v1"]);
  });

  it("can report multiple new ids in one tick", () => {
    const state = createDetectionState();
    detectNewIds(state, ["v1"]);
    const newIds = detectNewIds(state, ["v1", "v2", "v3"]);
    expect(newIds.sort()).toEqual(["v2", "v3"]);
  });
});
