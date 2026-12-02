# Thunderkick — API surface (verified live)

Games: Esqueleto Explosivo (`tk-esqueleto-a`), Pink Elephants 2 (`tk-s1-g29`),
1429 Uncharted Seas (`tk-uncharted`).
Entry: `https://forfun.thunderkick.com/gamelauncher/play/generic?device=desktop&gameId={id}&operatorId=2&playMode=demo`
Client: `https://d10seqx7f7ksi7.cloudfront.net/launcher/1.136.11/generic.js`
Spin button: right edge ≈ (1265,405) @1360×850; game boots straight into
playable state (CASH 5000, BET 1.00, FREE PLAY).

## Flow
1. `POST /gamelauncher/api/launch/generic/` (bootstrap) → iframe URL.
2. `POST /gamelauncher/api/info/` (client info).
3. `POST https://forfun.thunderkick.com/monolith` body
   `GetFreeGameSessionRequest` → `{balance 5000 EUR, sessionId}`.
4. `POST .../monolith` body `GetConfigRequest` → bet levels, game config.
5. `POST .../monolith?urid={uuid}` body `NewGameRoundRequest`
   (contains `bets:[{amount:1,currencyiso:EUR}]`) → `NewGameRoundResponse`.
6. `POST /gamelauncher/api/report` (`launched`, `started`) — telemetry.

## Spin req/res (logged in `../harness/logs/thunderkick_*.jsonl+.har`)
- Request: `POST /monolith?urid=...` JSON with
  `servicerequests:[{requesttype:"gs.newgameround", gamerequests:[{requesttype:"main.spin"...}]}]`,
  finance bet 1.00 EUR.
- Response vanilla slots (Esqueleto/Uncharted):
  `gameresponses[0].classname:"tk.g.slots.vanilla.rs.SpinResponse"`,
  `state.gameparts.main.{finalsymbols,reelindices}`,
  `totalbetmultiplier`, `totalwinamount`, `bets:[{value:{amount:1,...}}]`,
  `updatedaccounts...balance`, `totalbalance`, `gameover:true`,
  `replayid`, `gameroundid`.
- Response Pink Elephants: `...rs.SpinResponse` with
  `sue:{na:"spin",go:true,tbm:<bet mult>,twa:<total win>}`, `wwins` on wins.

## Win / loss
- Vanilla: `totalwinamount` — `0`/`0.000000` = loss, `>0` = win.
- Pink: `sue.twa` — `0.00` loss, `0.900/0.600` win (with `wwins`).
- Observed: Esqueleto 1W/5L, Pink 2W/7L, Uncharted 4W/2L. Balance 5000 → 4999
  after €1 bet on loss.
