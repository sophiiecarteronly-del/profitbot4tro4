import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { explainSignalServer } from "./explain.server";

const schema = z.object({
  dir: z.string().max(20), conf: z.number(), exp: z.string().max(10),
  res: z.enum(["win", "loss"]).optional(),
  checks: z.array(z.string().max(300)).max(30),
  candles: z.array(z.object({ o: z.number(), h: z.number(), l: z.number(), c: z.number() })).max(120),
  image: z.string().max(2_000_000).optional(),
});

export const explainSignal = createServerFn({ method: "POST" })
  .inputValidator((d) => schema.parse(d))
  .handler(async ({ data }) => explainSignalServer(data));
