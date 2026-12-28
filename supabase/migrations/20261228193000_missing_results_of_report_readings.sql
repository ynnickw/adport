-- What the platform left out of a reading, so the finished report can still say it.
alter table private.report_readings add column missing jsonb not null default '[]';
