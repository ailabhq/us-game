import { describe, expect, it } from "vitest";
import { errorText } from "../../web/js/ext/predict/account.js";
import { errorStatuses, sheetErrors } from "../src/errors.js";
import { HttpError, answering, fail } from "../src/http.js";

const scopes = [undefined, "agent", "forecast", "withdraw", "signup", "delete"];

describe("the sheet's words for the Worker's errors", () => {
  it("has user text for every code the Worker can send the sheet", () => {
    const wordless = sheetErrors.filter((code) => scopes.every((scope) => errorText(code, scope) === `Something went wrong (${code}).`));
    expect(wordless).toEqual([]);
  });

  it("lists only codes that have a status", () => {
    expect(sheetErrors.filter((code) => !Number.isInteger(errorStatuses[code]))).toEqual([]);
  });
});

describe("the error table", () => {
  it("answers a code with the table's status and nothing else", async () => {
    for (const [code, status] of Object.entries(errorStatuses)) {
      const response = await answering(() => {
        throw fail(code);
      });
      expect(response.status, code).toBe(status);
      expect(await response.json()).toEqual({ error: code });
    }
  });

  it("refuses a status that is not the code's, and a code that is not listed", () => {
    expect(() => new HttpError(403, "not_found")).toThrow(/not_found answers 404/);
    expect(() => new HttpError(404, "not_a_code")).toThrow(/no status/);
    expect(() => fail("toString")).toThrow(/toString/);
  });

  it("keeps the extra fields a route adds to an answer", async () => {
    const response = await answering(() => {
      throw fail("locked", { question: "EIA-CA/2026-12-07" });
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "locked", question: "EIA-CA/2026-12-07" });
  });
});
