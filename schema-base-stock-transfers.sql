-- schema-base-stock-transfers.sql — run in the Supabase SQL editor (additive).
--
-- Journal of direct Base B20 tokenized stock transfers sent through Splitsy.
-- Complements `base_stock_escrow_deposits` and onchain indexers so both sender
-- and recipient immediately see who sent what in their wallet history and
-- Stocks ledger, even for raw ERC-20 transfers after the recipient has claimed
-- their account.
--
-- A JOURNAL, NOT AN AUTHORITY. The Base chain is always the source of truth
-- for balances; this table records transfer metadata once the tx is submitted.
create table if not exists base_stock_transfers (
  tx_hash        text not null,            -- lowercased 0x transaction hash on Base
  chain_id       integer not null,         -- 8453 (Base) or 84532 (Base Sepolia)
  token_address  text not null,            -- lowercased 0x B20 stock contract address
  token_symbol   text not null,            -- e.g. 'TSLAc'
  from_address      text not null,            -- lowercased 0x sender address
  to_address        text not null,            -- lowercased 0x recipient address
  raw_amount        text not null,            -- uint256 raw B20 base units as decimal string
  ui_shares         text not null,            -- display snapshot at transfer time
  sender_provider   text,                     -- optional Splitsy social provider when signed in
  sender_handle     text,                     -- optional Splitsy social handle when signed in
  sender_avatar_url text,                     -- optional Splitsy avatar URL when signed in
  created_at        timestamptz not null default now(),
  primary key (chain_id, tx_hash)
);

create index if not exists idx_base_stock_transfers_from
  on base_stock_transfers (chain_id, from_address, created_at desc);

create index if not exists idx_base_stock_transfers_to
  on base_stock_transfers (chain_id, to_address, created_at desc);

-- Deny-all to anon and authenticated roles; service role bypasses RLS.
alter table base_stock_transfers enable row level security;
