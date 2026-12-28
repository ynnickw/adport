-- An upload that the platform refused changed nothing, so it needs no check there.
alter table private.creative_media_distributions
  drop constraint creative_media_distributions_status_check,
  add constraint creative_media_distributions_status_check check (status in ('STARTED','ACCEPTED','UNCONFIRMED','REFUSED'));
