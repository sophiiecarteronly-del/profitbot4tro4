<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules
- Gemini is called from the browser with the user's own keys (stored in localStorage) so they can rotate accounts; do not move it to the Lovable gateway without asking.
- Signal logic lives in src/lib/engine.ts; finalDecision is the single 90% gate, covered by src/test/engine.test.ts.
- Candles are read from the pixels of the shared Binomo screen (src/lib/screenReader.ts); no external price feed, the user only wants the real Binomo chart.
- On-demand signal explanations (incl. lost trades) go through the Lovable AI Gateway in src/lib/explain.*.ts with the saved Binomo capture and candles; the user asked for this, Gemini keys still drive the live signal.
- Session context lives in src/lib/trading-session.ts and React memory only, because higher-timeframe observations expire within the open trading session; never persist captures or Gemini keys to a server without consent.
- Entries use closed candles, snapshot-bound expiring Gemini confirmation, engine advanceEntry stability/cooldown, and matching session context to prevent stale or rapid opposite signals; finalDecision remains the minimum-confidence gate.
- Liquidity heuristics live in src/lib/liquidity.ts and consume only bounded closed pixel candles; keep them informational and independent from the entry gate to preserve signal behavior.
- Memoize candle charts and liquidity readings, cache unchanged closed-chart analysis, and debounce browser persistence without capture images to keep long sessions responsive.
- Money management lives in src/lib/risk.ts and only advises (stake, daily goal/stop alerts, stats); it never blocks or enables entries, because the engine blockers and finalDecision own that.
