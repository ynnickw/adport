-- eBay marketplace account deletion notices name the seller only by eBay user ID. Grants keep a
-- SHA-256 digest of that ID beside the encrypted credential so a notice finds its connections
-- without decrypting the vault. Staged (unsaved) authorizations carry the same digest.
set local lock_timeout = '5s';

alter table private.provider_credentials
  add column subject_digest text check (subject_digest is null or subject_digest ~ '^[0-9a-f]{64}$');
create index provider_credentials_subject_digest_idx
  on private.provider_credentials (provider, subject_digest) where subject_digest is not null;

alter table private.provider_account_selections
  add column subject_digest text check (subject_digest is null or subject_digest ~ '^[0-9a-f]{64}$');
create index provider_account_selections_subject_digest_idx
  on private.provider_account_selections (provider, subject_digest) where subject_digest is not null;
