//! LiteSVM tests for exit_guard. The "swap" here is a stand-in: an SPL token
//! instruction the vault PDA signs (owner set swap_program = token program),
//! so every guard can be hit without Jupiter. The real Jupiter swap runs in
//! scripts/fork-run.ts on a mainnet fork.

use anchor_lang::{
    prelude::Pubkey, solana_program::instruction::Instruction, solana_program::program_pack::Pack,
    system_program, InstructionData, ToAccountMetas,
};
use anchor_spl::associated_token::{self, get_associated_token_address};
use anchor_spl::token::spl_token;
use exit_guard::{accounts as acc, instruction as ix, Limits, Vault, VAULT_SEED};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

const SO: &[u8] = include_bytes!("../../../target/deploy/exit_guard.so");

struct T {
    svm: LiteSVM,
    owner: Keypair,
    agent: Keypair,
    thief: Keypair,
    mint: Pubkey,
    out_mint: Pubkey,
    vault: Pubkey,
    vault_tokens: Pubkey,
    vault_out: Pubkey,
    owner_tokens: Pubkey,
    payout: Pubkey,
    thief_out: Pubkey,
    thief_tokens: Pubkey,
    reserve: Pubkey,
}

fn put_mint(svm: &mut LiteSVM, key: Pubkey) {
    let mut data = vec![0u8; spl_token::state::Mint::LEN];
    spl_token::state::Mint { mint_authority: None.into(), supply: 1 << 60, decimals: 6, is_initialized: true, freeze_authority: None.into() }
        .pack_into_slice(&mut data);
    svm.set_account(key, Account { lamports: 1_000_000_000, data, owner: spl_token::ID, executable: false, rent_epoch: 0 }).unwrap();
}

fn put_tokens(svm: &mut LiteSVM, key: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) {
    let mut data = vec![0u8; spl_token::state::Account::LEN];
    spl_token::state::Account {
        mint,
        owner,
        amount,
        delegate: None.into(),
        state: spl_token::state::AccountState::Initialized,
        is_native: None.into(),
        delegated_amount: 0,
        close_authority: None.into(),
    }
    .pack_into_slice(&mut data);
    svm.set_account(key, Account { lamports: 1_000_000_000, data, owner: spl_token::ID, executable: false, rent_epoch: 0 }).unwrap();
}

fn balance(svm: &LiteSVM, key: Pubkey) -> u64 {
    spl_token::state::Account::unpack(&svm.get_account(&key).unwrap().data).unwrap().amount
}

fn send(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> Result<(), String> {
    let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), signers, svm.latest_blockhash());
    let r = svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")));
    svm.expire_blockhash();
    r
}

fn limits(t: &T) -> Limits {
    Limits {
        agent: t.agent.pubkey(),
        swap_program: spl_token::ID,
        reserve: t.reserve,
        max_slice: 100,
        max_total: 250,
        floor_e9: 500_000_000, // at least 0.5 out per 1 in
        min_reserve: 1_000,
    }
}

fn setup() -> T {
    let mut svm = LiteSVM::new();
    svm.add_program(exit_guard::ID, SO).unwrap();
    let (owner, agent, thief) = (Keypair::new(), Keypair::new(), Keypair::new());
    for k in [&owner, &agent, &thief] {
        svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
    }
    let (mint, out_mint) = (Pubkey::new_unique(), Pubkey::new_unique());
    put_mint(&mut svm, mint);
    put_mint(&mut svm, out_mint);
    let vault = Pubkey::find_program_address(&[VAULT_SEED, owner.pubkey().as_ref(), mint.as_ref()], &exit_guard::ID).0;
    let vault_tokens = get_associated_token_address(&vault, &mint);
    let (owner_tokens, payout, thief_out, thief_tokens, vault_out, reserve) =
        (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    put_tokens(&mut svm, owner_tokens, mint, owner.pubkey(), 1_000);
    put_tokens(&mut svm, payout, out_mint, owner.pubkey(), 0);
    put_tokens(&mut svm, thief_out, out_mint, thief.pubkey(), 0);
    put_tokens(&mut svm, thief_tokens, mint, thief.pubkey(), 0);
    // stand-in liquidity: out tokens the vault PDA can pay from in the fake swap
    put_tokens(&mut svm, vault_out, out_mint, vault, 10_000);
    put_tokens(&mut svm, reserve, mint, Pubkey::new_unique(), 50_000);
    let mut t = T { svm, owner, agent, thief, mint, out_mint, vault, vault_tokens, vault_out, owner_tokens, payout, thief_out, thief_tokens, reserve };

    let l = limits(&t);
    let init = Instruction {
        program_id: exit_guard::ID,
        accounts: acc::InitVault {
            owner: t.owner.pubkey(),
            mint: t.mint,
            out_mint: t.out_mint,
            vault: t.vault,
            vault_tokens: t.vault_tokens,
            payout: t.payout,
            token_program: spl_token::ID,
            associated_token_program: associated_token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: ix::InitVault { limits: l }.data(),
    };
    let dep = Instruction {
        program_id: exit_guard::ID,
        accounts: acc::Deposit { owner: t.owner.pubkey(), vault: t.vault, mint: t.mint, owner_tokens: t.owner_tokens, vault_tokens: t.vault_tokens, token_program: spl_token::ID }
            .to_account_metas(None),
        data: ix::Deposit { amount: 500 }.data(),
    };
    let o = t.owner.insecure_clone();
    send(&mut t.svm, &[init, dep], &o, &[&o]).expect("init + deposit");
    assert_eq!(balance(&t.svm, t.vault_tokens), 500);
    t
}

/// the fake swap: vault PDA pays `out` from its out-mint stash into `to`
fn pay_route(t: &T, to: Pubkey, out: u64) -> Instruction {
    spl_token::instruction::transfer(&spl_token::ID, &t.vault_out, &to, &t.vault, &[], out).unwrap()
}

fn sell(t: &mut T, signer: &Keypair, payout: Pubkey, amount: u64, min_out: u64, route: Instruction) -> Result<(), String> {
    let mut metas = acc::SellSlice {
        agent: signer.pubkey(),
        vault: t.vault,
        mint: t.mint,
        vault_tokens: t.vault_tokens,
        payout,
        reserve: t.reserve,
        swap_program: spl_token::ID,
        token_program: spl_token::ID,
    }
    .to_account_metas(None);
    // remaining accounts = the route's accounts; the vault PDA is signed by the program, not the tx
    metas.extend(route.accounts.iter().map(|m| anchor_lang::solana_program::instruction::AccountMeta { is_signer: false, ..m.clone() }));
    let i = Instruction { program_id: exit_guard::ID, accounts: metas, data: ix::SellSlice { amount, min_out, route: route.data }.data() };
    send(&mut t.svm, &[i], signer, &[signer])
}

fn expect_err(r: Result<(), String>, needle: &str) {
    match r {
        Ok(()) => panic!("expected failure containing {needle}, but it passed"),
        Err(logs) => assert!(logs.contains(needle), "expected {needle}, logs:\n{logs}"),
    }
}

fn sold(t: &T) -> u64 {
    let data = t.svm.get_account(&t.vault).unwrap().data;
    <Vault as anchor_lang::AccountDeserialize>::try_deserialize(&mut &data[..]).unwrap().sold
}

#[test]
fn agent_sells_slices_until_the_total_cap() {
    let mut t = setup();
    let a = t.agent.insecure_clone();
    let (p, r1) = (t.payout, pay_route(&t, t.payout, 60));
    sell(&mut t, &a, p, 100, 50, r1).expect("slice 1");
    let r2 = pay_route(&t, p, 55);
    sell(&mut t, &a, p, 100, 50, r2).expect("slice 2");
    assert_eq!(balance(&t.svm, p), 115);
    assert_eq!(sold(&t), 200);
    let r3 = pay_route(&t, p, 60);
    expect_err(sell(&mut t, &a, p, 100, 50, r3), "TotalCapHit");
    let r4 = pay_route(&t, p, 30);
    sell(&mut t, &a, p, 50, 25, r4).expect("last 50 fits under 250");
    assert_eq!(sold(&t), 250);
}

#[test]
fn only_the_named_agent_can_sell() {
    let mut t = setup();
    let thief = t.thief.insecure_clone();
    let (p, r) = (t.payout, pay_route(&t, t.payout, 60));
    expect_err(sell(&mut t, &thief, p, 100, 50, r), "ConstraintHasOne");
}

#[test]
fn proceeds_cannot_go_to_another_account() {
    let mut t = setup();
    let a = t.agent.insecure_clone();
    let (to, r) = (t.thief_out, pay_route(&t, t.thief_out, 60));
    expect_err(sell(&mut t, &a, to, 100, 50, r), "ConstraintHasOne");
    // and paying the thief while passing the real payout fails the min_out check
    let (p, r) = (t.payout, pay_route(&t, t.thief_out, 60));
    expect_err(sell(&mut t, &a, p, 100, 50, r), "MinOutMissed");
}

#[test]
fn slice_cap_floor_and_min_out_hold() {
    let mut t = setup();
    let a = t.agent.insecure_clone();
    let p = t.payout;
    let r = pay_route(&t, p, 200);
    expect_err(sell(&mut t, &a, p, 101, 60, r), "SliceTooBig");
    let r = pay_route(&t, p, 60);
    expect_err(sell(&mut t, &a, p, 100, 49, r), "BelowFloor");
    let r = pay_route(&t, p, 40);
    expect_err(sell(&mut t, &a, p, 100, 50, r), "MinOutMissed");
    assert_eq!(sold(&t), 0);
}

#[test]
fn thin_pool_reserve_stops_the_sale() {
    let mut t = setup();
    let (r, owner) = (t.reserve, t.owner.pubkey());
    put_tokens(&mut t.svm, r, t.mint, owner, 999);
    let a = t.agent.insecure_clone();
    let (p, route) = (t.payout, pay_route(&t, t.payout, 60));
    expect_err(sell(&mut t, &a, p, 100, 50, route), "ReserveTooThin");
}

#[test]
fn agent_cannot_drain_or_delegate_the_vault() {
    let mut t = setup();
    let a = t.agent.insecure_clone();
    let p = t.payout;
    // move the bag to the thief: payout does not grow, so min_out fails
    let steal = spl_token::instruction::transfer(&spl_token::ID, &t.vault_tokens, &t.thief_tokens, &t.vault, &[], 100).unwrap();
    expect_err(sell(&mut t, &a, p, 100, 50, steal), "MinOutMissed");
    // approve the thief as delegate: caught before anything else
    let approve = spl_token::instruction::approve(&spl_token::ID, &t.vault_tokens, &t.thief.pubkey(), &t.vault, &[], 500).unwrap();
    expect_err(sell(&mut t, &a, p, 100, 50, approve), "VaultTampered");
    assert_eq!(balance(&t.svm, t.vault_tokens), 500);
}

#[test]
fn owner_can_withdraw_and_close_any_time_agent_cannot() {
    let mut t = setup();
    let wd = |t: &T, who: Pubkey, dest: Pubkey, amount: u64| Instruction {
        program_id: exit_guard::ID,
        accounts: acc::Withdraw { owner: who, vault: t.vault, mint: t.mint, vault_tokens: t.vault_tokens, owner_tokens: dest, token_program: spl_token::ID }
            .to_account_metas(None),
        data: ix::Withdraw { amount }.data(),
    };
    let a = t.agent.insecure_clone();
    let i = wd(&t, a.pubkey(), t.thief_tokens, 100);
    expect_err(send(&mut t.svm, &[i], &a, &[&a]), "ConstraintHasOne");
    let o = t.owner.insecure_clone();
    let i = wd(&t, o.pubkey(), t.owner_tokens, 100);
    send(&mut t.svm, &[i], &o, &[&o]).expect("owner withdraw");
    assert_eq!(balance(&t.svm, t.owner_tokens), 600);
    let close = Instruction {
        program_id: exit_guard::ID,
        accounts: acc::Withdraw { owner: o.pubkey(), vault: t.vault, mint: t.mint, vault_tokens: t.vault_tokens, owner_tokens: t.owner_tokens, token_program: spl_token::ID }
            .to_account_metas(None),
        data: ix::CloseVault {}.data(),
    };
    send(&mut t.svm, &[close], &o, &[&o]).expect("close");
    assert_eq!(balance(&t.svm, t.owner_tokens), 1_000);
    assert!(t.svm.get_account(&t.vault).map_or(true, |a| a.lamports == 0));
}
