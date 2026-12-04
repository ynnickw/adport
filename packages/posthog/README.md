# @adport/provider-posthog

Connect a PostHog Cloud (US or EU) or self-hosted project to Adport with a read-only personal API key. The package reads session acquisition and conversion counts through the Query API and lists Actions and custom events as goals through `analytics_acquisition_report` and `analytics_goals`. Configure `POSTHOG_HOST`, `POSTHOG_PERSONAL_API_KEY` and `POSTHOG_PROJECT_ID` or run `adport connect posthog`.

See the [connection guide](https://github.com/ynnickw/adport/blob/main/docs/providers/posthog.md) and [shared reporting contract](https://github.com/ynnickw/adport/blob/main/docs/providers/website-analytics.md).
