-- schema-base-stock-escrow.sql — run in the Supabase SQL editor (additive).
--
-- Index of StockHandleEscrow deposits on Base, mirroring schema-escrow-deposits.sql
-- so login can discover held B20 tokenized stocks for a handle without scanning
-- Base chain logs.
--
-- AN INDEX, NOT AN AUTHORITY. The StockHandleEscrow contract on Base is the
-- sole authority on whether a deposit is still open, expired, or reclaimed.
create table if not exists base_stock_escrow_deposits (
  escrow_address    text not null,            -- lowercased 0x StockHandleEscrow address on Base
  deposit_id        text not null,            -- uint256 as decimal string
  chain_id          integer not null,         -- 8453 (Base) or 84532 (Base Sepolia)
  token_address     text not null,            -- lowercased 0x B20 stock contract address
  token_symbol      text not null,            -- e.g. 'TSLAc'
  provider          text not null,            -- 'x' | 'discord' | 'email'
  handle            text not null,            -- normalized: no leading @, lowercased
  depositor_address text not null,            -- lowercased 0x sender address
  raw_amount        text not null,            -- uint256 raw B20 base units as decimal string
  ui_shares         text not null,            -- display snapshot at deposit time
  status            text not null default 'open' check (status in ('open','released','reclaimed')),
  tx_hash           text,                     -- deposit transaction hash on Base
  release_tx_hash   text,                     -- release or reclaim transaction hash on Base
  created_at        timestamptz not null default now(),
  released_at       timestamptz,
  primary key (escrow_address, deposit_id)
);

create index if not exists idx_base_stock_escrow_open
  on base_stock_escrow_deposits (chain_id, provider, handle)
  where status = 'open';

create index if not exists idx_base_stock_escrow_depositor
  on base_stock_escrow_deposits (chain_id, depositor_address)
  where status = 'open';

-- Deny-all to anon and authenticated roles; service role bypasses RLS.
alter table base_stock_escrow_deposits enable row level security;
