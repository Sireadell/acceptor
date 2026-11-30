# Public jobs on Base Sepolia (TESTNET)

All wallets here are ours: buyer 0xf662DFb86ce0ef24e7E3bC18D44A0ffcaD496bB4, seller 0x33554e3Bda9bB17921aF6fCC239A69f212402e33, judge 0x13DAdC0631DbFa7d96da672BC4d9d813dE97917A. Test USDC only. Telegraph answers replayed from checks bought on 2026-11-27 (each receipt says "recorded").

| Contract | Job | Verdict | Settlement | Receipt |
|---|---|---|---|---|
| Ours (ERC-8183 + flat fee hook) | 1 | COMPLETE | [complete](https://sepolia.basescan.org/tx/0x07ac7cee783bdd4c6fa5835717c6c707eab90a75b180f2e651f2d0aa9f7d9168) | receipts/own-1.json |
| Ours (ERC-8183 + flat fee hook) | 2 | REJECT | [reject](https://sepolia.basescan.org/tx/0xdd3fd1fb3cb75f155fe88dcc02b372eae48d39c33fb79afe9f01e9d9c1cb5908) | receipts/own-2.json |
| Ours (ERC-8183 + flat fee hook) | 3 | HOLD | no call, refund after expiry | receipts/own-3.json |
| Ours (ERC-8183 + flat fee hook) | 4 | REJECT (a required part was never delivered) | [reject](https://sepolia.basescan.org/tx/0xe6c227df482110b92c5bcb43dd8f0443b2f78fbb49596e3fe92fdcc3d0d5ddf7) | receipts/own-4.json |
| Ours (ERC-8183 + flat fee hook) | 5 | HOLD (no saved answer for either claim) | no call; [buyer refunded](https://sepolia.basescan.org/tx/0x65c2b5864b7823f432a922b5fa1f81ffbb23e798b096c8f8cc36d9d18c8324e3) after expiry, [fee returned](https://sepolia.basescan.org/tx/0xd253f3cc8a192b670d13c69a4e0889deaf45c5fd2271fb27752ed5860de7efe2) | receipts/own-5.json |
| Ours (ERC-8183 + flat fee hook) | 6 | REJECT (my order wording asked for a part the work did not name; a setup mistake) | [buyer refunded](https://sepolia.basescan.org/tx/0x991511aead62c7691f44af3cb24cc0c045667d083dc6dda359bce1348164da37) | receipts/own-6.json |
| Ours (ERC-8183 + flat fee hook) | 7 | REJECT (same setup mistake, plus the claim said the transfer failed) | [buyer refunded](https://sepolia.basescan.org/tx/0x5e61fb6535f28f72c626be10dfe1b2a02819d2069cbb73c11937aa06ae456901) | receipts/own-7.json |
| Ours (ERC-8183 + flat fee hook) | 8 | COMPLETE, Truvian transfer check says the Base transfer settled | [seller paid](https://sepolia.basescan.org/tx/0x00f6c455242a8504a5bdab2e86e1c4e55404e1bd22d214f1517b6d90edc0cfe6) | receipts/own-8.json |
| Ours (ERC-8183 + flat fee hook) | 9 | REJECT, the claim said the transfer failed, Truvian says it settled | [buyer refunded](https://sepolia.basescan.org/tx/0x067a83e076989f6b5764b77d38af13428217a0f40df8224a520d8caf58fc79d4) | receipts/own-9.json |
| Ours (ERC-8183 + flat fee hook) | 10 | COMPLETE (outside seller, Truvian's wallet; Telegraph checks only, $0.03) | [seller paid 9.90 of 10](https://sepolia.basescan.org/tx/0x686539051f101d6b60b729a57a7561961df8324d2b453096c4a2063e57ba5455) | receipts/own-10.json |
| Virtuals ACP | 485 | COMPLETE | [complete](https://sepolia.basescan.org/tx/0x0bf795b92d6cf469e53bb9824a1fd724c040a35ef431b0a5732bb6f0e1faa1d2) | receipts/virtuals-485.json |
| Virtuals ACP | 486 | REJECT | [reject](https://sepolia.basescan.org/tx/0x7a56882ae5933a46ed71f317575105f657937f562faf199a61eaf3cc1b216dd3) | receipts/virtuals-486.json |
| Virtuals ACP | 487 | HOLD | no call, refund after expiry | receipts/virtuals-487.json |

Contracts: ours 0x9D4277CEB09DcFE557dDd1c06a593aA740D22b92 (reused qntx ERC-8183 kernel, MIT), flat fee hook 0xB37C4439B1578aa034433f130ed3dfbff4944A46 (ours). Virtuals ACP 0x0b93793923CD5De81850aF8604a233f3f24d461e.

Each settlement sends the receipt hash as its reason. Opening and submit transactions: see jobs.log.

Note on the two HOLD rows (own job 3, Virtuals job 487): both delivered work with a required part left out. They were judged under the first rule, which held such jobs. Today Acceptor refuses them, because an appeal cannot add a missing part and waiting only delays the buyer's refund. A HOLD is now used when the evidence is thin or the sources disagree. These two jobs are shown as they happened. Own job 4 is the same kind of job run under today's rule, and it is refused at once. Own job 5 is a HOLD under today's rule: the work looked complete, but this run replays saved answers and had none for that company, so it moved no money. A fresh hold like job 5 refunds the buyer one hour after it expires.


Jobs 6 to 9 use Truvian (a separate Season II entry) as outside evidence: the work is a claim about one Base mainnet transfer, and Truvian's transfer check settles it. Jobs 6 and 7 were refused partly because my first order text asked for a part the work did not name. That was my mistake, not Truvian's. Jobs 8 and 9 are the same test with the order fixed. Log: jobs-truvian.log.