import { describe, expect, test } from "bun:test";
import type { FeeSchedule, NormalizedBook } from "@polify/schemas";
import fixture from "../../../fixtures/replay/spec-fixture.json";
import { D, decide, feesForFill, maxQualifyingPrice, POLICY_V1, walkAsks, type DecisionInput } from "../src/index";

const NOW = new Date("2026-12-03T12:00:00Z");

function book(overrides: Partial<NormalizedBook> = {}): NormalizedBook {
  return {
    ...(fixture.book as Omit<NormalizedBook, "observedAt" | "venueTime">),
    observedAt: new Date(NOW.getTime() - 5_000).toISOString(),
    venueTime: null,
    ...overrides,
  };
}

function input(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    forecast: fixture.forecast as DecisionInput["forecast"],
    book: book(),
    fees: fixture.fees as FeeSchedule,
    quantity: fixture.quantity,
    marketStatus: "open",
    policy: POLICY_V1,
    now: NOW,
    ...overrides,
  };
}

const side = (r: ReturnType<typeof decide>, s: "YES" | "NO") => r.sides.find((x) => x.side === s)!;

describe("spec §5 replay fixture", () => {
  const r = decide(input());

  test("YES entry walks 40 @ 0.58 then 60 @ 0.60", () => {
    expect(side(r, "YES").entry).toBe(fixture.expected.YES.entry);
    expect(side(r, "YES").cost).toBe(fixture.expected.YES.cost);
    expect(side(r, "YES").pointEdge).toBe(fixture.expected.YES.pointEdge);
  });

  test("NO cost 0.42 incl. fees gives −0.02 edge", () => {
    expect(side(r, "NO").cost).toBe(fixture.expected.NO.cost);
    expect(side(r, "NO").pointEdge).toBe(fixture.expected.NO.pointEdge);
  });

  test("verdict is PASS with machine-readable reasons", () => {
    expect(r.verdict).toBe("PASS");
    expect(r.reasons).toContain("edge_below_min");
    expect(r.reasons).toContain("conservative_edge_nonpositive");
  });

  test("screenshot price is never used for the decision", () => {
    expect(side(r, "YES").entry).not.toBe(fixture.screenshotYesPrice);
  });
});

describe("decision gates", () => {
  const cheapYes = book({ yesAsks: [{ price: "0.50", size: "1000" }] });

  test("qualifying YES when edges clear", () => {
    const r = decide(input({ book: cheapYes, fees: { kind: "none", source: "test" } }));
    expect(r.verdict).toBe("YES");
    expect(side(r, "YES").pointEdge).toBe("0.1");
    expect(side(r, "YES").conservativeEdge).toBe("0.05");
    expect(side(r, "YES").cashCost).toBe("50");
  });

  test("stale book suppresses the entry", () => {
    const r = decide(input({ book: { ...cheapYes, observedAt: new Date(NOW.getTime() - 31_000).toISOString() }, fees: { kind: "none", source: "t" } }));
    expect(r.verdict).toBe("PASS");
    expect(side(r, "YES").reasons).toEqual(["stale_quote"]);
  });

  test("missing fee schedule never assumes zero", () => {
    const r = decide(input({ book: cheapYes, fees: { kind: "unknown" } }));
    expect(r.verdict).toBe("PASS");
    expect(side(r, "YES").reasons).toContain("fee_unknown");
    expect(side(r, "YES").cost).toBeNull();
    expect(side(r, "YES").maxQualifyingPrice).toBeNull();
  });

  test("one-sided book: empty side reports insufficient depth, other side can still qualify", () => {
    const r = decide(input({ book: { ...cheapYes, noAsks: [] }, fees: { kind: "none", source: "t" } }));
    expect(side(r, "NO").reasons).toContain("insufficient_depth");
    expect(side(r, "NO").entry).toBeNull();
    expect(r.verdict).toBe("YES");
  });

  test("partial depth is not executable at the requested size", () => {
    const r = decide(input({ book: book({ yesAsks: [{ price: "0.40", size: "30" }] }), fees: { kind: "none", source: "t" } }));
    expect(side(r, "YES").filled).toBe("30");
    expect(side(r, "YES").reasons).toContain("insufficient_depth");
  });

  test("insufficient evidence abstains → PASS with null probability", () => {
    const r = decide(input({ forecast: { abstained: true, reason: "insufficient evidence" }, book: cheapYes }));
    expect(r.verdict).toBe("PASS");
    expect(side(r, "YES").probability).toBeNull();
    expect(r.reasons).toContain("abstained");
  });

  test("closed market never qualifies", () => {
    const r = decide(input({ book: cheapYes, fees: { kind: "none", source: "t" }, marketStatus: "closed" }));
    expect(r.verdict).toBe("PASS");
    expect(r.reasons).toContain("market_closed");
  });

  test("picks the side with the larger conservative edge", () => {
    const r = decide(
      input({
        forecast: { abstained: false, pYes: "0.50", low: "0.45", high: "0.55" },
        book: book({ yesAsks: [{ price: "0.30", size: "500" }], noAsks: [{ price: "0.35", size: "500" }] }),
        fees: { kind: "none", source: "t" },
      }),
    );
    expect(r.verdict).toBe("YES"); // YES cons 0.15 vs NO cons 0.10
  });

  test("rejects an inconsistent forecast range", () => {
    expect(() => decide(input({ forecast: { abstained: false, pYes: "0.6", low: "0.65", high: "0.7" } }))).toThrow();
  });

  test("NO range is the complement of the YES range", () => {
    const r = decide(input());
    expect(side(r, "NO").probability).toBe("0.4");
    expect(side(r, "NO").lowProbability).toBe("0.35");
  });
});

describe("fills and fees", () => {
  test("walkAsks sorts levels and ignores empty ones", () => {
    const f = walkAsks([{ price: "0.6", size: "60" }, { price: "0.58", size: "40" }, { price: "0.1", size: "0" }], 100);
    expect(f.complete).toBe(true);
    expect(f.gross.toString()).toBe("59.2");
  });

  const kalshi = (balancePrecision: string) =>
    ({ kind: "kalshi_quadratic", rate: "0.07", balancePrecision, source: "t" }) as const;

  test("Kalshi fee: 6dp trade fees, order cost aligned up to cent precision", () => {
    // trade fees 0.68208 + 1.008 = 1.69008; gross 59.2 → 60.89008 → 60.90 → fee 1.70
    const fee = feesForFill(kalshi("0.01"), [
      { price: new D("0.58"), size: new D(40) },
      { price: new D("0.60"), size: new D(60) },
    ]);
    expect(fee!.toString()).toBe("1.7");
  });

  test("Kalshi fee: direct-member centicent precision", () => {
    const fee = feesForFill(kalshi("0.0001"), [{ price: new D("0.58"), size: new D(40) }]);
    expect(fee!.toString()).toBe("0.6821"); // 23.2 + 0.68208 → 23.8821
  });

  test("Kalshi fee matches the published table: 100 @ $0.50 = $1.75", () => {
    expect(feesForFill(kalshi("0.01"), [{ price: new D("0.5"), size: new D(100) }])!.toString()).toBe("1.75");
  });

  test("Polymarket fee matches the published table (rate 0.05, 100 @ $0.70 = $1.05)", () => {
    const fee = feesForFill({ kind: "polymarket_rate", rate: "0.05", exponent: 1, source: "t" }, [
      { price: new D("0.7"), size: new D(100) },
    ]);
    expect(fee!.toString()).toBe("1.05");
  });

  test("Polymarket fee rounds each fill to 5 dp", () => {
    const fee = feesForFill({ kind: "polymarket_rate", rate: "0.01", exponent: 1, source: "t" }, [
      { price: new D("0.001"), size: new D(1) }, // 0.00000999 → 0.00001
    ]);
    expect(fee!.toString()).toBe("0.00001");
  });

  test("max qualifying price respects price-dependent fees on the tick grid", () => {
    const p = maxQualifyingPrice(
      { p: new D("0.60"), low: new D("0.55") },
      { kind: "kalshi_quadratic", rate: "0.07", balancePrecision: "0.01", source: "t" },
      100,
      new D("0.01"),
      new D("0.03"),
    );
    // Conservative gate binds: need cost < 0.55.
    // 0.53: fee ceil(0.07*100*.53*.47 = 1.7437) = 1.75 → cost .5475 ✓ ; 0.54: fee 1.74 → cost .5574 ✗
    expect(p!.toString()).toBe("0.53");
  });
});
