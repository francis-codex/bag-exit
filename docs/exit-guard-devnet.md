# exit_guard on devnet, 8 dec 2026

program `Gvisxfu8gQ55WL3av9zKC4pC2D59whjz49Zz94J9hACi`, run with `npm run guard:devnet` (devnet SOL only). jupiter does not run on devnet, so the swap is a token transfer the vault signs, same as the tests. every refusal is a real failed transaction.

```
devnet · exit_guard Gvisxfu8gQ55WL3av9zKC4pC2D59whjz49Zz94J9hACi · payer Bq2yRpo1oDokRugVw6NwGSDJBVbAbHt7nssSREzNTjht
OK      owner opens vault, deposits 500, caps 100/slice 250 total  https://explorer.solana.com/tx/Qp9GT2h9265ZxoyZgcBH3yCxACQ82iJ3xdAiry55jiHfsAcwSmrR9yaFbnLrPjE9z8VThnC9N4uRFE7tfSRdd23?cluster=devnet
OK      agent sells 100 for 60, owner gets paid  https://explorer.solana.com/tx/3wfNgLUHG9Wa9PDifdBreHG9kuH4zjpDX5Zyev7qVg6Q2LQARTso3dwFMUwS7aHSEBcPcLkf642G3a5muH4khVp?cluster=devnet
REFUSED stranger tries to sell (ConstraintHasOne)  https://explorer.solana.com/tx/2SvGjkZsmLUvHoCXpUkTnHhRtoKZmdiCChbiU1TCTE2kf81gpsrnENw9xy5BATB1NFEHNZq5ZkB5dGqDjXZ5WfVF?cluster=devnet
REFUSED agent sends proceeds to another wallet (ConstraintHasOne)  https://explorer.solana.com/tx/2UaxwQRw1sapLHcQ87UUJAp2LXsvXKJm5ZaenbZDbARx955RvrQBdMbf8HjLHAfkYzkEs8WXCoGy8vPTEUuEpwGa?cluster=devnet
REFUSED agent pays the thief, passes real payout (MinOutMissed)  https://explorer.solana.com/tx/4kqhbhZfj76Vfozp5FYYSDe4EMzMqTiCPunQvWKfuVnXVxCLjLqchVx3JCPGFmAymjn1Uf8RbrVF8cEvsPQ8567C?cluster=devnet
REFUSED slice over the 100 cap (SliceTooBig)  https://explorer.solana.com/tx/46Vqdyp8AbyNiCeBcbdezcro5KpMWJkUbktACVF3iMi8hJ5Ke3zBvfFPPmCFngv7ac9uCmjfazv6DQ5U32D1yQFa?cluster=devnet
REFUSED min out under the owner price floor (BelowFloor)  https://explorer.solana.com/tx/39ojvdNroMPynnww6RbPnT4LEyyFYouQ1iNBHwQRt3q2KqVTK5o27EBXSKiwAM2eo5gUNbNmutnFiftRF8v1rKqM?cluster=devnet
REFUSED route pays less than min out (MinOutMissed)  https://explorer.solana.com/tx/5u2GzjwGskDzu7bykzCWv3nUJ3mBVXnzwRBJyjtBLsScFNKoytdUvYypZTrbNeqHkZniaCgv4qLxh28MFjji47LK?cluster=devnet
REFUSED agent approves the thief on the vault (VaultTampered)  https://explorer.solana.com/tx/3E3dfn15TBnjJe82GFUtS6T6VUDUw9cpYcNmrCqcWDb5JnZePiXyedaXJVA7LmX3Wa14rf4RLd2pU2xXPtDs3YE5?cluster=devnet
OK      agent sells 100 again  https://explorer.solana.com/tx/5HHt9boByGSDQKLjunkTeLbJdBWASJzc13sNQURSmTWFKmSd5BpxUAABVug8ofDiemaCeCQjW517uLCt83rrQXeb?cluster=devnet
REFUSED third 100 would pass the 250 total (TotalCapHit)  https://explorer.solana.com/tx/59yDMCzvAJ38NaXbqT3SEdb6Bu2tmRPLjPkvhtP72BcdSUy5NCFMdoEtkKt8Ei89RkzPs5XMsgZHHFjDuMUSpPvi?cluster=devnet
owner payout 9TqiUXgkGAEa9STwi6xtRcLV5gshctLC9GJAk1hbDn8Q: 115 · every case behaved
```
