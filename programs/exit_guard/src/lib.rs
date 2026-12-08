//! exit_guard: the owner parks a bag in a vault, an agent key may sell it in
//! capped slices, and every slice's proceeds can only land in the owner's own
//! token account. The agent never holds the bag and never touches the payout.
//!
//! Enforced on chain, per slice:
//!   - only the agent the owner named can call sell_slice
//!   - slice size <= max_slice, running total <= max_total
//!   - min_out >= the owner's price floor (agent cannot dump below it)
//!   - the watched pool reserve is still >= min_reserve (liquidity not pulled)
//!   - after the swap: vault spent <= slice, payout grew by >= min_out
//!   - the swap runs through the one program the owner allowed
//! The owner can change limits, withdraw or close at any time.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, Transfer};

declare_id!("Gvisxfu8gQ55WL3av9zKC4pC2D59whjz49Zz94J9hACi");

pub const VAULT_SEED: &[u8] = b"vault";
const E9: u128 = 1_000_000_000;

#[program]
pub mod exit_guard {
    use super::*;

    pub fn init_vault(ctx: Context<InitVault>, limits: Limits) -> Result<()> {
        limits.check()?;
        let v = &mut ctx.accounts.vault;
        v.owner = ctx.accounts.owner.key();
        v.mint = ctx.accounts.mint.key();
        v.out_mint = ctx.accounts.out_mint.key();
        v.payout = ctx.accounts.payout.key();
        v.sold = 0;
        v.bump = ctx.bumps.vault;
        v.apply(&limits);
        emit!(LimitsSet { vault: v.key(), max_slice: v.max_slice, max_total: v.max_total, floor_e9: v.floor_e9 });
        Ok(())
    }

    pub fn set_limits(ctx: Context<OwnerOnly>, limits: Limits) -> Result<()> {
        limits.check()?;
        let v = &mut ctx.accounts.vault;
        v.apply(&limits);
        emit!(LimitsSet { vault: v.key(), max_slice: v.max_slice, max_total: v.max_total, floor_e9: v.floor_e9 });
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, GuardError::ZeroAmount);
        let a = &ctx.accounts;
        token::transfer(
            CpiContext::new(
                a.token_program.key(),
                Transfer {
                    from: a.owner_tokens.to_account_info(),
                    to: a.vault_tokens.to_account_info(),
                    authority: a.owner.to_account_info(),
                },
            ),
            amount,
        )
    }

    pub fn sell_slice<'info>(
        ctx: Context<'info, SellSlice<'info>>,
        amount: u64,
        min_out: u64,
        route: Vec<u8>,
    ) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(amount > 0, GuardError::ZeroAmount);
        require!(amount <= v.max_slice, GuardError::SliceTooBig);
        let new_total = v.sold.checked_add(amount).ok_or(GuardError::Overflow)?;
        require!(new_total <= v.max_total, GuardError::TotalCapHit);
        require!(ctx.accounts.reserve.amount >= v.min_reserve, GuardError::ReserveTooThin);

        // floor: min_out must be at least amount * floor / 1e9, rounded up
        let floor_out = ((amount as u128) * (v.floor_e9 as u128)).div_ceil(E9);
        require!(min_out > 0 && (min_out as u128) >= floor_out, GuardError::BelowFloor);

        let before_in = ctx.accounts.vault_tokens.amount;
        let before_out = ctx.accounts.payout.amount;

        // the swap: owner-allowed program, accounts as passed, vault PDA signs
        let vault_key = v.key();
        let metas: Vec<AccountMeta> = ctx
            .remaining_accounts
            .iter()
            .map(|a| AccountMeta {
                pubkey: a.key(),
                is_signer: a.is_signer || a.key() == vault_key,
                is_writable: a.is_writable,
            })
            .collect();
        let ix = Instruction { program_id: v.swap_program, accounts: metas, data: route };
        let owner = v.owner;
        let mint = v.mint;
        let seeds: &[&[u8]] = &[VAULT_SEED, owner.as_ref(), mint.as_ref(), &[v.bump]];
        let mut infos = ctx.remaining_accounts.to_vec();
        infos.push(ctx.accounts.swap_program.to_account_info());
        invoke_signed(&ix, &infos, &[seeds])?;

        ctx.accounts.vault_tokens.reload()?;
        ctx.accounts.payout.reload()?;
        // the swap must not have handed the vault's tokens to anyone
        let vt = &ctx.accounts.vault_tokens;
        require!(vt.owner == vault_key && vt.delegate.is_none() && vt.close_authority.is_none(), GuardError::VaultTampered);
        let after_in = ctx.accounts.vault_tokens.amount;
        let after_out = ctx.accounts.payout.amount;
        let spent = before_in.saturating_sub(after_in);
        require!(spent <= amount, GuardError::SpentTooMuch);
        let got = after_out.checked_sub(before_out).ok_or(GuardError::PayoutShrank)?;
        require!(got >= min_out, GuardError::MinOutMissed);

        let v = &mut ctx.accounts.vault;
        v.sold = new_total;
        emit!(SliceSold { vault: v.key(), amount, spent, got, sold: v.sold });
        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        require!(amount > 0, GuardError::ZeroAmount);
        pay_back(&ctx.accounts.vault, &ctx.accounts.vault_tokens, &ctx.accounts.owner_tokens, &ctx.accounts.token_program, amount)
    }

    pub fn close_vault(ctx: Context<Withdraw>) -> Result<()> {
        let a = &ctx.accounts;
        let left = a.vault_tokens.amount;
        if left > 0 {
            pay_back(&a.vault, &a.vault_tokens, &a.owner_tokens, &a.token_program, left)?;
        }
        let v = &a.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.owner.as_ref(), v.mint.as_ref(), &[v.bump]];
        token::close_account(CpiContext::new_with_signer(
            a.token_program.key(),
            CloseAccount {
                account: a.vault_tokens.to_account_info(),
                destination: a.owner.to_account_info(),
                authority: v.to_account_info(),
            },
            &[seeds],
        ))?;
        a.vault.close(a.owner.to_account_info())
    }
}

fn pay_back<'info>(
    v: &Account<'info, Vault>,
    from: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    tp: &Program<'info, Token>,
    amount: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[VAULT_SEED, v.owner.as_ref(), v.mint.as_ref(), &[v.bump]];
    token::transfer(
        CpiContext::new_with_signer(
            tp.key(),
            Transfer { from: from.to_account_info(), to: to.to_account_info(), authority: v.to_account_info() },
            &[seeds],
        ),
        amount,
    )
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct Limits {
    pub agent: Pubkey,
    pub swap_program: Pubkey,
    pub reserve: Pubkey,
    pub max_slice: u64,
    pub max_total: u64,
    pub floor_e9: u64,
    pub min_reserve: u64,
}

impl Limits {
    fn check(&self) -> Result<()> {
        require!(self.max_slice > 0 && self.max_slice <= self.max_total, GuardError::BadLimits);
        require!(self.floor_e9 > 0, GuardError::BadLimits);
        require!(self.swap_program != crate::ID, GuardError::BadLimits);
        require!(self.agent != Pubkey::default(), GuardError::BadLimits);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub mint: Pubkey,
    pub out_mint: Pubkey,
    pub payout: Pubkey,
    pub swap_program: Pubkey,
    pub reserve: Pubkey,
    pub max_slice: u64,
    pub max_total: u64,
    pub sold: u64,
    pub floor_e9: u64,
    pub min_reserve: u64,
    pub bump: u8,
}

impl Vault {
    fn apply(&mut self, l: &Limits) {
        self.agent = l.agent;
        self.swap_program = l.swap_program;
        self.reserve = l.reserve;
        self.max_slice = l.max_slice;
        self.max_total = l.max_total;
        self.floor_e9 = l.floor_e9;
        self.min_reserve = l.min_reserve;
    }
}

#[derive(Accounts)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    pub mint: Account<'info, Mint>,
    pub out_mint: Account<'info, Mint>,
    #[account(
        init, payer = owner, space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, owner.key().as_ref(), mint.key().as_ref()], bump
    )]
    pub vault: Account<'info, Vault>,
    #[account(
        init, payer = owner,
        associated_token::mint = mint, associated_token::authority = vault,
        associated_token::token_program = token_program
    )]
    pub vault_tokens: Account<'info, TokenAccount>,
    /// proceeds go here and only here: an out_mint account the owner controls
    #[account(token::mint = out_mint, token::authority = owner)]
    pub payout: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner, has_one = mint)]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_tokens: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault, associated_token::token_program = token_program)]
    pub vault_tokens: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SellSlice<'info> {
    pub agent: Signer<'info>,
    #[account(
        mut, has_one = agent, has_one = mint, has_one = payout, has_one = reserve, has_one = swap_program,
        seeds = [VAULT_SEED, vault.owner.as_ref(), mint.key().as_ref()], bump = vault.bump
    )]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault, associated_token::token_program = token_program)]
    pub vault_tokens: Account<'info, TokenAccount>,
    #[account(mut)]
    pub payout: Account<'info, TokenAccount>,
    pub reserve: Account<'info, TokenAccount>,
    /// CHECK: pinned to vault.swap_program by has_one
    pub swap_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner, has_one = mint)]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault, associated_token::token_program = token_program)]
    pub vault_tokens: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_tokens: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct LimitsSet {
    pub vault: Pubkey,
    pub max_slice: u64,
    pub max_total: u64,
    pub floor_e9: u64,
}

#[event]
pub struct SliceSold {
    pub vault: Pubkey,
    pub amount: u64,
    pub spent: u64,
    pub got: u64,
    pub sold: u64,
}

#[error_code]
pub enum GuardError {
    #[msg("amount must be above zero")]
    ZeroAmount,
    #[msg("limits invalid")]
    BadLimits,
    #[msg("slice is bigger than max_slice")]
    SliceTooBig,
    #[msg("this slice would pass max_total")]
    TotalCapHit,
    #[msg("pool reserve is below the owner's minimum")]
    ReserveTooThin,
    #[msg("min_out is below the owner's price floor")]
    BelowFloor,
    #[msg("swap took more than the slice")]
    SpentTooMuch,
    #[msg("payout account balance went down")]
    PayoutShrank,
    #[msg("payout grew by less than min_out")]
    MinOutMissed,
    #[msg("vault token account owner, delegate or close authority changed")]
    VaultTampered,
    #[msg("overflow")]
    Overflow,
}
