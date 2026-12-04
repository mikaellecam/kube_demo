import { describe, expect, it } from "vitest";
import { itemApplies } from "./event-checklist.service";

describe("a checklist item applies when every characteristic it requires is ticked", () => {
  const ticked = ["alcool", "campus"];

  it("an item requiring nothing applies everywhere", () => {
    expect(itemApplies({ requiredCharacteristicIds: [] }, [])).toBe(true);
  });

  it("all required ticked: applies; one missing: does not", () => {
    expect(itemApplies({ requiredCharacteristicIds: ["alcool", "campus"] }, ticked)).toBe(true);
    expect(itemApplies({ requiredCharacteristicIds: ["alcool", "nuitee"] }, ticked)).toBe(false);
  });

  it("extra ticks on the project do not matter", () => {
    expect(itemApplies({ requiredCharacteristicIds: ["alcool"] }, ticked)).toBe(true);
  });
});
