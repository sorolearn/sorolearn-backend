import { describe, expect, it } from "vitest";
import { COURSE_SLUGS, isKnownCourse } from "./courses.js";

describe("isKnownCourse", () => {
  it.each(COURSE_SLUGS)("accepts %s", (slug) => {
    expect(isKnownCourse(slug)).toBe(true);
  });

  it("serves the three learning paths the frontend offers", () => {
    expect([...COURSE_SLUGS]).toEqual(["beginner", "intermediate", "advanced"]);
  });

  it.each([
    ["wrong case", "Beginner"],
    ["surrounding whitespace", " beginner"],
    ["a prefix of a real slug", "begin"],
    ["an inherited property name", "constructor"],
    ["the empty string", ""],
  ])("rejects %s", (_label, slug) => {
    expect(isKnownCourse(slug)).toBe(false);
  });

  it.each([undefined, null, 1, {}, ["beginner"]])("rejects the non-string %j", (value) => {
    expect(isKnownCourse(value)).toBe(false);
  });
});
