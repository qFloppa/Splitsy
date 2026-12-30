-- schema-base-stock-asks.sql — run in the Supabase SQL editor (additive).
--
-- Stock payment requests ("Ask @alice for 1.5 TSLAc") on Base, mirroring the
-- "owes me" ask flow for USDC IOUs on Arc. When paid, the payer transfers the
-- verified B20 tokenized stock on Base directly to `requester_address` and the
-- row flips to `paid` after verifying the onchain Transfer receipt.
create table if not exists base_stock_asks (
  id                   uuid primary key default gen_random_uuid(),
  chain_id             integer not null,
  requester_address    text not null,            -- lowercased 0x wallet where requester receives stock
  requester_provider   text,                     -- 'x' | 'discord' | 'email' | 'google' | null
  requester_handle     text,                     -- requester social handle if signed in socially
  requester_avatar_url text,
  target_provider      text not null,            -- 'x' | 'discord' | 'email' | 'wallet'
  target_handle        text not null,            -- normalized handle or lowercased 0x address
  target_address       text,                     -- lowercased 0x wallet if known at ask time
  token_address        text not null,            -- lowercased verified Coinbase B20 contract address
  token_symbol         text not null,            -- e.g. 'TSLAc'
  ui_shares            text not null,            -- requested UI share quantity as decimal string
  note                 text not null default '', -- optional "what for" reason
  status               text not null default 'open' check (status in ('open', 'paid', 'cancelled')),
  paid_tx_hash         text,
  created_at           timestamptz not null default now(),
  paid_at              timestamptz
);

create index if not exists idx_base_stock_asks_target_handle
  on base_stock_asks (chain_id, target_provider, target_handle)
  where status = 'open';

create index if not exists idx_base_stock_asks_target_address
  on base_stock_asks (chain_id, target_address)
  where status = 'open' and target_address is not null;

create index if not exists idx_base_stock_asks_requester
  on base_stock_asks (chain_id, requester_address)
  where status = 'open';

create unique index if not exists idx_base_stock_asks_paid_tx
  on base_stock_asks (chain_id, paid_tx_hash)
  where paid_tx_hash is not null;

-- Deny-all to anon and authenticated roles; service role bypasses RLS.
alter table base_stock_asks enable row level security;
