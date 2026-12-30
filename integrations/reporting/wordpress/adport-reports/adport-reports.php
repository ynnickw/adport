<?php
/**
 * Plugin Name: Adport Reports for WooCommerce
 * Plugin URI: https://www.adport.dev/
 * Description: Compare yesterday’s advertising spend and paid orders in your store currency.
 * Version: 0.1.0
 * Requires PHP: 8.0
 * Requires Plugins: woocommerce
 * License: GPL-2.0-or-later
 */
defined('ABSPATH') || exit;
add_action('wp_dashboard_setup', function () {
    if (current_user_can('manage_woocommerce') && function_exists('wc_get_orders')) {
        wp_add_dashboard_widget('adport_reports', 'Adport · Yesterday (UTC)', 'adport_render_summary');
    }
});
function adport_render_summary() {
    if (!current_user_can('manage_woocommerce')) return;
    if (!defined('ADPORT_REPORTS_KEY') || !ADPORT_REPORTS_KEY) {
        echo '<p>Configure a read-only ADPORT_REPORTS_KEY in wp-config.php first.</p>';
        return;
    }
    $r = wp_remote_post('https://app.adport.dev/api/v1/tools/report', [
        'timeout' => 12, 'redirection' => 0,
        'headers' => ['Authorization' => 'Bearer ' . ADPORT_REPORTS_KEY, 'Content-Type' => 'application/json'],
        'body' => wp_json_encode(['level'=>'account','date_range'=>'yesterday','metrics'=>['spend','roas'],'limit'=>1000])
    ]);
    $d = json_decode(wp_remote_retrieve_body($r), true);
    if (wp_remote_retrieve_response_code($r) !== 200 || empty($d['summary']['complete']) || !empty($d['errors']) || !empty($d['warnings']) || !empty($d['truncated'])) {
        echo '<p>Complete report unavailable. Check Adport.</p>';
        return;
    }
    $currency = get_woocommerce_currency();
    $day = $d['resolved_date_range']['start'];
    $start = strtotime($day . ' 00:00:00 UTC');
    $orders = wc_get_orders(['date_paid'=>$start.'...'.($start+86399),'limit'=>501,'type'=>'shop_order']);
    if (count($orders)>500) { echo '<p>More than 500 orders. Totals withheld.</p>'; return; }
    $sales = 0;
    foreach ($orders as $order) {
        if ($order->get_currency() === $currency) $sales += (float)$order->get_total() - (float)$order->get_total_refunded();
    }
    echo '<p>'.esc_html($day.' · Paid orders less refunds · '.$currency.' '.number_format_i18n($sales,2)).'</p>';
    foreach ($d['summary']['groups'] as $group) {
        if ($group['currency'] === $currency && isset($group['metrics']['spend'])) {
            echo '<p>'.esc_html('Ad spend · '.$currency.' '.number_format_i18n($group['metrics']['spend'],2)).'</p>';
            return;
        }
    }
    echo '<p>No matching spend data.</p>';
}
