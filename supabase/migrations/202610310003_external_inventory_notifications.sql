-- Monitoring may discover document URLs on external course repositories.
-- Keep existing native event addresses and bind every external address to its source identity.
alter table public.notification_events drop constraint notification_events_url_check;
alter table public.notification_events add constraint notification_events_url_check check (
  url ~ '^https://ilias\.studium\.kit\.edu/(goto\.php/[a-z]+/[0-9]+|)$'
  or (
    document_source_id is not null
    and document_source_id = 'web:' || url
    and length(url) <= 2000
    and url ~ '^https?://[a-zA-Z0-9.-]+\.[a-zA-Z][a-zA-Z0-9-]*(/|$)'
    and url !~* '^https?://[^/]*\.(local|internal|lan|home|invalid)(/|$)'
    and url !~* '[?&][^=&]*(session|token|auth|password|secret|signature|credential)[^=&]*='
  )
);
alter table public.notification_events drop constraint notification_events_event_key_check;
alter table public.notification_events add constraint notification_events_event_key_check check (
  length(event_key) <= 500 or (document_source_id is not null and document_source_id like 'web:%' and length(event_key) <= 2500)
);
