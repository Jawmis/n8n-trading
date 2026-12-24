import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { MarketQuoteModel, PaperPositionStopModel } from "./paper-portfolio";
import { processPaperPositionStops } from "./paper-position-stops";

afterEach(() => mock.restore());

test("one quote read serves multiple stops and only fresh crossings reach the claim", async () => {
  const stops = [
    { _id: "first", asset: "BTC", side: "long", stopPriceMicros: "100000000" },
    { _id: "second", asset: "BTC", side: "short", stopPriceMicros: "100000000" },
    { _id: "stale", asset: "ETH", side: "long", stopPriceMicros: "100000000" },
    { _id: "missing", asset: "SOL", side: "long", stopPriceMicros: "100000000" },
  ];
  spyOn(PaperPositionStopModel, "updateMany").mockResolvedValue({} as never);
  spyOn(PaperPositionStopModel, "find").mockReturnValue({ lean: async () => stops } as never);
  const read = spyOn(MarketQuoteModel, "find").mockReturnValue({
    lean: async () => [
      { asset: "BTC", bid: "99", ask: "101", capturedAt: new Date() },
      { asset: "ETH", bid: "99", ask: "101", capturedAt: new Date(0) },
    ],
  } as never);
  const claim = spyOn(PaperPositionStopModel, "findOneAndUpdate").mockResolvedValue(null);
  await processPaperPositionStops();
  expect(read).toHaveBeenCalledTimes(1);
  expect(claim).toHaveBeenCalledTimes(2);
  for (const id of ["first", "second"]) {
    expect(claim).toHaveBeenCalledWith({ _id: id, status: "active" }, expect.anything(), expect.anything());
  }
});
