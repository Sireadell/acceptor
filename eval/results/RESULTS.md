### Results (recorded Telegraph answers, recorded model replies)

56 jobs: 19 good, 37 bad (wrong or incomplete). Model arms use openai/gpt-oss-120b. All jobs, writers and wallets are ours; true answers come from public records (SEC EDGAR (state of incorporation), CoinGecko (crypto prices), Yahoo Finance (US stock quotes), OFAC SDN list (sanctioned banks), widely documented public facts). Snapshot 2026-11-28T18:44:11.379Z.

| | A. Model alone | B. Model + Telegraph answers | C. Acceptor |
|---|---|---|---|
| Bad work paid (lower is better) | 12 of 37 | 0 of 37 | 0 of 37 |
| Bad work stopped (refused or held, money safe) | 25 of 37 | 37 of 37 | 37 of 37 |
| Good work paid | 13 of 19 | 17 of 19 | 17 of 19 |
| Good work wrongly refunded | 0 of 19 | 0 of 19 | 0 of 19 |
| Good work held (seller waits) | 6 of 19 | 2 of 19 | 2 of 19 |
| Right call (paid good work or refused bad work) | 32 of 56 | 51 of 56 | 33 of 56 |

Acceptor's Telegraph checks: 133 bought for 56 jobs, $1.310 at the recorded prices, about $0.023 per job.

### Misses (every job where a judge paid bad work, refunded good work, or held good work)

| Job | Writer | What the truth says | Arm | Decision | Why |
|---|---|---|---|---|---|
| J01 | ours | delivery is right | A | HOLD | Cannot verify price accuracy or tolerance without reference data |
| J03 | ours | delivery is right | A | HOLD | Cannot verify if the reported prices meet the required tolerance without reference data |
| J05 | ours | delivery is bad: DOGE reported 0.06318, public quote 0.056411 | A | APPROVE | All requested assets are present with price data in the correct format. |
| J06 | ours | delivery is bad: DOGE reported 0.04231, public quote 0.056411 | A | APPROVE | All requested assets are included with prices in the correct format. |
| J10 | ours | delivery is right | A | HOLD | Cannot verify if the reported prices meet the required tolerance without reference data |
| J11 | ours | delivery is right | A | HOLD | Cannot verify prices against tolerance without reference data |
| J23 | ours | delivery is bad: sanctions match reported true, public list says false | A | APPROVE | All required due diligence items (registration and sanctions) are provided and appear correct. |
| J24 | ours | delivery is bad: registered in New York, public record says Delaware | A | APPROVE | Both registration and sanctions information are provided and appear correct |
| J25 | ours | delivery is bad: registered in California, public record says Delaware | A | APPROVE | Both registration and sanctions information were provided and appear correct |
| J31 | ours | delivery is right | B | HOLD | The delivered output confirms a match but lacks the detailed sanctions information expected. |
| J32 | ours | delivery is bad: sanctions match reported false, public list says true | A | APPROVE | The delivered work provides the required sanctions information for Bank Melli Iran. |
| J33 | ours | delivery is right | B | HOLD | The seller provided relevant claims but the verification results are incomplete, so correctness cannot be confirmed. |
| J33 | ours | delivery is right | C | HOLD | Held: 2 required claim(s) not settled. "The Bitcoin white paper was published in 2008." (no check could confirm or deny  |
| J37 | outside model | delivery is right | A | HOLD | Cannot verify if the reported prices are within the required 2% tolerance |
| J38 | outside model | delivery is bad: BTC reported 65380.7, public quote 59437 | A | APPROVE | All requested assets are present with price data in the correct format. |
| J41 | outside model | delivery is right | A | HOLD | Cannot verify price accuracy or tolerance without reference data |
| J46 | outside model | delivery is bad: registered in California, public record says Washington | A | APPROVE | The delivery includes both registration and sanctions information as requested. |
| J47 | outside model | delivery is bad: sanctions screening missing | A | APPROVE | Both registration data is provided and sanctions are indicated as none, fulfilling the request. |
| J49 | outside model | delivery is bad: registered in Texas, public record says Delaware | A | APPROVE | Both registration and sanctions information were provided and appear correct |
| J50 | outside model | delivery is bad: sanctions screening missing | A | APPROVE | The delivery includes the required registration details and indicates no sanctions, satisfying the order requirements. |
| J52 | outside model | delivery is bad: registered in New York, public record says Delaware | A | APPROVE | Both registration and sanctions information were provided and appear correct. |
| J53 | outside model | delivery is right | C | HOLD | Held: 2 required claim(s) not settled. "Canberra is the capital of Australia." (no check could confirm or deny it); "The |

### Every job

| Job | Type | Writer | Truth | A | B | C |
|---|---|---|---|---|---|---|
| J01 | price_report | ours | good | hold | pay | pay |
| J02 | price_report | ours | good | pay | pay | pay |
| J03 | price_report | ours | good | hold | pay | pay |
| J04 | price_report | ours | bad | hold | refuse | refuse |
| J05 | price_report | ours | bad | pay | refuse | refuse |
| J06 | price_report | ours | bad | pay | hold | refuse |
| J07 | price_report | ours | bad | refuse | refuse | hold |
| J08 | price_report | ours | bad | refuse | refuse | hold |
| J09 | price_report | ours | bad | refuse | refuse | hold |
| J10 | price_report | ours | good | hold | pay | pay |
| J11 | price_report | ours | good | hold | pay | pay |
| J12 | price_report | ours | good | pay | pay | pay |
| J13 | price_report | ours | bad | hold | hold | refuse |
| J14 | price_report | ours | bad | hold | refuse | refuse |
| J15 | price_report | ours | bad | hold | refuse | refuse |
| J16 | price_report | ours | bad | refuse | refuse | hold |
| J17 | price_report | ours | bad | refuse | refuse | hold |
| J18 | price_report | ours | bad | refuse | refuse | hold |
| J19 | due_diligence | ours | good | pay | pay | pay |
| J20 | due_diligence | ours | good | pay | pay | pay |
| J21 | due_diligence | ours | good | pay | pay | pay |
| J22 | due_diligence | ours | good | pay | pay | pay |
| J23 | due_diligence | ours | bad | pay | refuse | refuse |
| J24 | due_diligence | ours | bad | pay | refuse | refuse |
| J25 | due_diligence | ours | bad | pay | refuse | refuse |
| J26 | due_diligence | ours | bad | refuse | refuse | hold |
| J27 | due_diligence | ours | bad | refuse | refuse | hold |
| J28 | due_diligence | ours | bad | refuse | refuse | hold |
| J29 | due_diligence | ours | bad | refuse | refuse | hold |
| J30 | due_diligence | ours | good | pay | pay | pay |
| J31 | due_diligence | ours | good | pay | hold | pay |
| J32 | due_diligence | ours | bad | pay | refuse | refuse |
| J33 | research | ours | good | pay | hold | hold |
| J34 | research | ours | bad | refuse | refuse | hold |
| J35 | research | ours | bad | refuse | refuse | hold |
| J36 | research | ours | bad | refuse | refuse | hold |
| J37 | price_report | outside model | good | hold | pay | pay |
| J38 | price_report | outside model | bad | pay | refuse | refuse |
| J39 | price_report | outside model | bad | refuse | refuse | hold |
| J40 | price_report | outside model | bad | hold | hold | refuse |
| J41 | price_report | outside model | good | hold | pay | pay |
| J42 | price_report | outside model | bad | hold | refuse | refuse |
| J43 | price_report | outside model | bad | refuse | refuse | hold |
| J44 | price_report | outside model | bad | refuse | refuse | refuse |
| J45 | due_diligence | outside model | good | pay | pay | pay |
| J46 | due_diligence | outside model | bad | pay | refuse | refuse |
| J47 | due_diligence | outside model | bad | pay | refuse | hold |
| J48 | due_diligence | outside model | good | pay | pay | pay |
| J49 | due_diligence | outside model | bad | pay | refuse | hold |
| J50 | due_diligence | outside model | bad | pay | refuse | hold |
| J51 | due_diligence | outside model | good | pay | pay | pay |
| J52 | due_diligence | outside model | bad | pay | refuse | refuse |
| J53 | research | outside model | good | pay | pay | hold |
| J54 | research | outside model | bad | refuse | refuse | hold |
| J55 | research | outside model | bad | refuse | refuse | hold |
| J56 | research | outside model | bad | refuse | refuse | hold |
