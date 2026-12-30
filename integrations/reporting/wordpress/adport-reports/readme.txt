=== Adport Reports for WooCommerce ===
Tags: advertising, woocommerce, reporting
Requires at least: 6.5
Tested up to: 7.2
Requires PHP: 8.0
Stable tag: 0.1.0
License: GPLv2 or later

Compare yesterday's paid order totals and ad spend in the store currency on your admin dashboard.

== Installation ==
Install WooCommerce and activate the plugin. Define ADPORT_REPORTS_KEY in wp-config.php using a dedicated read-only project key. Do not commit the key. Only shop managers and administrators with manage_woocommerce see the widget. Up to 500 orders are supported per UTC day. Orders and spend are compared without attributing sales to ads.

== External services ==
Once configured, loading the dashboard as a shop manager sends the API key and reporting parameters to https://app.adport.dev/api/v1/tools/report to fetch ad metrics. Order data stays on your site. Remove the key to stop requests.
Terms https://www.adport.dev/terms
Privacy https://www.adport.dev/privacy
