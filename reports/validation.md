# Roulette validation report

10,000,000 spins drawn with the game's `spinWheel()` (crypto.getRandomValues + rejection sampling) on Node v26.13.1, 2026-11-25T07:10:10.762Z. Run time 112 s.
A check is flagged only when p < 0.001. Outcomes were never re-drawn or adjusted; all p-values are reported as they came out.

**Result: 26 of 26 checks passed.**

| Group | Check | p-value | Result | Detail |
|---|---|---:|---|---|
| Distribution | Each number 1/37 (chi-square, 36 df) | 0.3868 | PASS | χ² = 37.81 |
| Distribution | No single number stands out (max |z|, Bonferroni ×37) | 0.0528 | PASS | max |z| = 3.19 |
| Distribution | Red / black / green (chi-square, 2 df) | 0.5341 | PASS | χ² = 1.254 |
| Distribution | Odd / even / zero (chi-square, 2 df) | 0.6519 | PASS | χ² = 0.856 |
| Distribution | Low / high / zero (chi-square, 2 df) | 0.5616 | PASS | χ² = 1.154 |
| Distribution | Dozens and zero (chi-square, 3 df) | 0.7979 | PASS | χ² = 1.014 |
| Distribution | Columns and zero (chi-square, 3 df) | 0.0153 | PASS | χ² = 10.425 |
| Distribution | Wheel quarters (chi-square, 3 df) | 0.5249 | PASS | χ² = 2.236 |
| Independence | Number vs number 1 spin earlier (37×37 table, 1296 df) | 0.3973 | PASS | χ² = 1308.6 |
| Independence | Number vs number 2 spins earlier (37×37 table, 1296 df) | 0.1024 | PASS | χ² = 1360.9 |
| Independence | Serial correlation, lags 1–10 (Bonferroni ×10) | 0.6330 | PASS | max |r| = 5.87e-4 |
| Independence | Runs test red / not red | 0.1273 | PASS | runs 4,993,869 vs 4,996,278, z = -1.52 |
| Independence | Runs test odd / not odd | 0.9094 | PASS | z = 0.11 |
| Independence | Runs test low / not low | 0.1655 | PASS | z = 1.39 |
| Streaks | Red streak lengths match geometric law (chi-square, 11 df) | 0.6050 | PASS | χ² = 9.18, longest 21 (typical ≈ 21.4) |
| Streaks | Black streak lengths match geometric law (chi-square, 11 df) | 0.4667 | PASS | χ² = 10.72, longest 22 (typical ≈ 21.4) |
| Streaks | Same number twice in a row (1/37) | 0.6353 | PASS | 270,027 vs 270,270 expected, z = -0.47 |
| Streaks | Same number three times in a row (1/1369) | 0.3650 | PASS | 7,382 vs 7,305 expected, z = 0.91 |
| House edge | Exact edge is 1/37 for all 157 positions and 152 call bets | exact | PASS | 0 deviations |
| House edge | Simulated edge within sampling error for every position (Bonferroni ×309) | 0.4413 | PASS | worst |z| = 3.19 |
| Game engine | Edge through the real engine ≈ 2.70% | 0.0883 | PASS | 2.527% ± 0.202% (95% CI), z = -1.70 |
| Game engine | Every round re-computed independently (36/k − 1) | exact | PASS | 0 errors in 10,000,000 rounds |
| Game engine | Money conserved and never negative | exact | PASS | 0 failures, 0 negative balances |
| Game engine | Settling twice never pays twice | exact | PASS | 0 failures |
| No manipulation | Outcomes ignore what the player covers | 0.3350 | PASS | hit rate z = 0.96 |
| No manipulation | Outcomes ignore the balance (above vs below €100, 36 df) | 0.5289 | PASS | χ² = 34.73 |

## Proportions

| Outcome | Observed | Expected | z |
|---|---:|---:|---:|
| red | 48.6357% | 48.6486% | -0.82 |
| black | 48.6571% | 48.6486% | 0.53 |
| green | 2.7072% | 2.7027% | 0.88 |
| odd | 48.6506% | 48.6486% | 0.12 |
| even | 48.6422% | 48.6486% | -0.41 |
| low | 48.6369% | 48.6486% | -0.74 |
| high | 48.6559% | 48.6486% | 0.46 |

## Number distribution

| Number | Count | vs N/37 |
|---:|---:|---:|
| 0 | 270,724 | 0.168% |
| 1 | 271,195 | 0.342% |
| 2 | 270,216 | -0.020% |
| 3 | 270,426 | 0.058% |
| 4 | 270,433 | 0.060% |
| 5 | 269,976 | -0.109% |
| 6 | 270,341 | 0.026% |
| 7 | 270,735 | 0.172% |
| 8 | 270,073 | -0.073% |
| 9 | 268,635 | -0.605% |
| 10 | 270,732 | 0.171% |
| 11 | 269,915 | -0.131% |
| 12 | 269,752 | -0.192% |
| 13 | 270,726 | 0.169% |
| 14 | 270,105 | -0.061% |
| 15 | 270,287 | 0.006% |
| 16 | 270,196 | -0.027% |
| 17 | 270,498 | 0.084% |
| 18 | 269,447 | -0.305% |
| 19 | 270,966 | 0.257% |
| 20 | 269,870 | -0.148% |
| 21 | 270,541 | 0.100% |
| 22 | 270,832 | 0.208% |
| 23 | 269,836 | -0.161% |
| 24 | 270,331 | 0.022% |
| 25 | 269,873 | -0.147% |
| 26 | 269,856 | -0.153% |
| 27 | 270,555 | 0.105% |
| 28 | 270,704 | 0.160% |
| 29 | 269,175 | -0.405% |
| 30 | 270,699 | 0.159% |
| 31 | 270,403 | 0.049% |
| 32 | 270,284 | 0.005% |
| 33 | 270,540 | 0.100% |
| 34 | 270,855 | 0.216% |
| 35 | 270,777 | 0.187% |
| 36 | 269,491 | -0.288% |

## Serial correlation

lag 1: r = -3.42e-4 (p = 0.2791)  
lag 2: r = -2.60e-4 (p = 0.4108)  
lag 3: r = -2.83e-4 (p = 0.3712)  
lag 4: r = 5.78e-4 (p = 0.0676)  
lag 5: r = -3.40e-4 (p = 0.2828)  
lag 6: r = 2.32e-4 (p = 0.4623)  
lag 7: r = 2.75e-4 (p = 0.3839)  
lag 8: r = 7.55e-6 (p = 0.9810)  
lag 9: r = 9.93e-5 (p = 0.7535)  
lag 10: r = 5.87e-4 (p = 0.0633)

## Streaks

Longest red streak 21, longest black streak 22 (typical longest for 10,000,000 spins ≈ 21.4). Longest run of zeros: 4.
Same number twice in a row: 270,027; three times: 7,382; zero twice in a row: 7,408.

| Red streak length | Observed | Expected |
|---:|---:|---:|
| 1 | 1,282,826 | 1,282,846 |
| 2 | 622,933 | 624,087 |
| 3 | 303,140 | 303,610 |
| 4 | 147,838 | 147,702 |
| 5 | 71,959 | 71,855 |
| 6 | 34,998 | 34,957 |
| 7 | 17,066 | 17,006 |
| 8 | 8,228 | 8,273 |
| 9 | 4,028 | 4,025 |
| 10 | 2,057 | 1,958 |
| 11 | 971 | 953 |
| ≥12 | 890 | 902 |

## House edge (theory 1/37 = 2.7027%)

| Bet type | Positions | Mean simulated edge | Range | Worst |z| |
|---|---:|---:|---|---:|
| straight | 37 | 2.703% | 2.37% … 3.29% | 3.19 |
| split | 60 | 2.712% | 2.45% … 3.09% | 3.01 |
| street | 12 | 2.707% | 2.58% … 2.87% | 1.58 |
| sixline | 11 | 2.715% | 2.64% … 2.81% | 1.53 |
| trio | 2 | 2.590% | 2.54% … 2.64% | 1.53 |
| firstfour | 1 | 2.570% | 2.57% … 2.57% | 1.51 |
| corner | 22 | 2.736% | 2.59% … 2.95% | 2.76 |
| dozen | 3 | 2.707% | 2.69% … 2.73% | 0.55 |
| column | 3 | 2.707% | 2.57% … 2.78% | 2.98 |
| red | 1 | 2.729% | 2.73% … 2.73% | 0.82 |
| black | 1 | 2.686% | 2.69% … 2.69% | 0.53 |
| odd | 1 | 2.699% | 2.70% … 2.70% | 0.12 |
| even | 1 | 2.716% | 2.72% … 2.72% | 0.41 |
| low | 1 | 2.726% | 2.73% … 2.73% | 0.74 |
| high | 1 | 2.688% | 2.69% … 2.69% | 0.46 |
| Voisins du Zéro | 1 | 2.690% | 2.69% … 2.69% | 0.37 |
| Tiers du Cylindre | 1 | 2.708% | 2.71% … 2.71% | 0.12 |
| Orphelins | 1 | 2.671% | 2.67% … 2.67% | 0.51 |
| Jeu Zéro | 1 | 2.712% | 2.71% … 2.71% | 0.13 |
| neighbours (all 148) | 148 | 2.703% | 2.57% … 2.93% | 2.77 |

Engine: 10,000,000 rounds by a random player (141,118 bankrolls of €100, 2,313,042 call bets, 4,401,657 rounds with ride off): handle €558,365,574, player net €-14,109,588, edge 2.527% ± 0.202%.
