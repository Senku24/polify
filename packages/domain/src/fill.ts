import type { BookLevel } from "@polify/schemas";
import { D, ZERO, type Dec } from "./decimal";

export interface FillLevel {
  price: Dec;
  size: Dec;
}

export interface FillResult {
  requested: Dec;
  filled: Dec;
  /** Sum of price × size across consumed levels, before fees. */
  gross: Dec;
  levels: FillLevel[];
  complete: boolean;
}

/** Walk asks in ascending price order until `quantity` contracts are filled. */
export function walkAsks(asks: readonly BookLevel[], quantity: number | Dec): FillResult {
  const requested = new D(quantity);
  const sorted = asks
    .map((l) => ({ price: new D(l.price), size: new D(l.size) }))
    .filter((l) => l.size.gt(0) && l.price.gt(0))
    .sort((a, b) => a.price.cmp(b.price));

  let remaining = requested;
  let gross = ZERO;
  const levels: FillLevel[] = [];
  for (const level of sorted) {
    if (remaining.lte(0)) break;
    const take = D.min(remaining, level.size);
    levels.push({ price: level.price, size: take });
    gross = gross.add(take.mul(level.price));
    remaining = remaining.sub(take);
  }
  const filled = requested.sub(D.max(remaining, ZERO));
  return { requested, filled, gross, levels, complete: remaining.lte(0) };
}
