import { describe, it, expect } from "vitest";
import { NextResponse } from "next/server";
import { readJson } from "./read-json";

const post = (body: string) => new Request("http://localhost/api/x", { method: "POST", body });

describe("readJson", () => {
  it("returns a parsed object", async () => {
    expect(await readJson(post('{"a":1}'))).toEqual({ a: 1 });
  });

  it("returns a parsed array", async () => {
    expect(await readJson(post("[1,2]"))).toEqual([1, 2]);
  });

  it("answers 400 to malformed JSON", async () => {
    const res = await readJson(post("{not json"));
    expect(res).toBeInstanceOf(NextResponse);
    expect((res as NextResponse).status).toBe(400);
    expect(await (res as NextResponse).json()).toEqual({ error: "The request body is not valid JSON." });
  });

  it("answers 400 to an empty body", async () => {
    const res = await readJson(post(""));
    expect(res).toBeInstanceOf(NextResponse);
    expect((res as NextResponse).status).toBe(400);
  });
});
