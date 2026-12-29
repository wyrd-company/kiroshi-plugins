// Styles for the Broam Kiroshi plugin, derived from the approved prototype (`broam.css`)
// and scoped inside a Shadow DOM. Uses only T3 Code's theme CSS variables for color.

export const STYLES = `
:host {
  color: var(--foreground, #18181b);
  font-family: inherit;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button { background: none; border: 0; padding: 0; margin: 0; color: inherit; font: inherit; }
input, select, textarea { font: inherit; color: inherit; }
.i { inline-size: 16px; block-size: 16px; flex: none; display: inline-block; }

.broam {
  display: block;
  inline-size: 100%;
  container: page / inline-size;
  --b-track: color-mix(in srgb, var(--foreground, #18181b) 11%, transparent);
  --b-forecast: color-mix(in srgb, var(--primary, #2563eb) 34%, transparent);
  --b-hatch: repeating-linear-gradient(135deg, color-mix(in srgb, var(--foreground, #18181b) 42%, transparent) 0 1.5px, transparent 1.5px 5px);
  --b-edge: color-mix(in srgb, var(--foreground, #18181b) 26%, transparent);
  font-size: 14px;
  line-height: 20px;
  color: var(--foreground, #18181b);
  max-inline-size: 1240px;
}
.broam :is(p, h2, h3, ul, ol) { margin: 0; padding: 0; }
.broam :is(ul, ol) { list-style: none; }
.broam h2 { font-size: 14px; font-weight: 600; line-height: 20px; }
.b-dim { color: var(--muted-foreground, #71717a); }
.b-sub { font-size: 12px; line-height: 17px; color: var(--muted-foreground, #71717a); }
.b-num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.b-warning { color: var(--warning-foreground, #b45309); }
.b-error { color: var(--error-foreground, var(--destructive-foreground, #b91c1c)); }
.b-success { color: var(--success-foreground, #15803d); }
.b-info { color: var(--info-foreground, #1d4ed8); }
.b-muted { color: var(--muted-foreground, #71717a); }
.b-grow { flex: 1; min-inline-size: 0; }
.b-end { margin-inline-start: auto; }
.b-gap { inline-size: 97px; }
.b-sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.b-hint { font-size: 12px; line-height: 17px; color: var(--muted-foreground, #71717a); }
.b-lead { max-inline-size: 70ch; }
.b-line { display: flex; gap: 7px; align-items: flex-start; font-size: 13px; line-height: 18px; }
.b-line .i { inline-size: 14px; block-size: 14px; margin-block-start: 2px; }

.b-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-block-size: 28px; padding: 3px 10px; border-radius: 8px;
  border: 1px solid var(--b-edge, var(--input, #d4d4d8));
  background: var(--popover, var(--background, #fff));
  color: var(--foreground, #18181b);
  font: inherit; font-size: 13px; font-weight: 500; line-height: 18px;
  white-space: nowrap; cursor: pointer; flex: none;
}
.b-btn:hover:not(:disabled, [aria-disabled="true"]) { background: color-mix(in srgb, var(--foreground, #18181b) 5%, var(--popover, var(--background, #fff))); }
.b-btn .i { inline-size: 14px; block-size: 14px; }
.b-primary { background: var(--primary, #2563eb); border-color: var(--primary, #2563eb); color: var(--primary-foreground, #fff); }
.b-primary:hover:not(:disabled, [aria-disabled="true"]) { background: color-mix(in srgb, var(--primary, #2563eb) 88%, var(--foreground, #18181b)); }
.b-ghost { border-color: transparent; background: transparent; }
.b-danger { color: var(--error-foreground, var(--destructive-foreground, #b91c1c)); }
.b-square { padding: 0; inline-size: 28px; }
.b-btn:is(:disabled, [aria-disabled="true"]) { opacity: .55; cursor: default; }
.b-btn[aria-busy="true"] { opacity: 1; }
.b-cell:disabled { cursor: default; }
:is(.b-btn, .b-cell, .b-name, .b-line-btn, .b-week, .d-edge, .d-num, .d-where button, .b-link, .b-switch, .w-amount, .w-label):focus-visible {
  outline: 2px solid var(--ring, #2563eb);
  outline-offset: 1px;
}
:is([data-focus="details-head"], [data-focus="details-override-head"], [data-focus="details-active-override-head"], [data-focus^="section-"][data-focus$="-head"]):focus-visible {
  outline: 2px solid var(--ring, #2563eb);
  outline-offset: 2px;
  border-radius: 6px;
}
:is([data-focus="details-head"], [data-focus="details-override-head"], [data-focus="details-active-override-head"], [data-focus^="section-"][data-focus$="-head"]):focus:not(:focus-visible) {
  outline: none;
}
.b-acts { display: inline-flex; gap: 6px; align-items: center; flex-wrap: wrap; }

.b-alert {
  display: flex; gap: 10px; align-items: center; padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--warning, #d97706) 34%, transparent);
  background: color-mix(in srgb, var(--warning, #d97706) 8%, transparent);
  margin-block-end: 14px;
}
.b-alert > .i { color: var(--warning-foreground, #b45309); }
.b-alert p { flex: 1; }
.b-alert b { font-weight: 600; }
.b-plan {
  border-color: color-mix(in srgb, var(--info, #2563eb) 34%, transparent);
  background: color-mix(in srgb, var(--info, #2563eb) 6%, transparent);
}
.b-plan > .i { color: var(--info-foreground, #1d4ed8); }
.b-alert-error {
  border-color: color-mix(in srgb, var(--error, var(--destructive, #dc2626)) 34%, transparent);
  background: color-mix(in srgb, var(--error, var(--destructive, #dc2626)) 8%, transparent);
}
.b-alert-error > .i { color: var(--error-foreground, var(--destructive-foreground, #b91c1c)); }

@media (prefers-reduced-motion: no-preference) {
  .spin { animation: b-spin 1.1s linear infinite; }
  @keyframes b-spin { to { rotate: 360deg; } }
}

/* A week */
.b-week { position: relative; block-size: 20px; border-radius: 6px; }
.b-week > :is(i, b) { position: absolute; inset-block: 4px; inset-inline-start: 0; border-radius: 99px; }
.b-week .b-track { inset-inline: 0; background: var(--b-track); }
.b-week .b-reserve { inset-inline: auto 0; background: var(--b-hatch); border-radius: 0 99px 99px 0; border-inline-start: 2px solid var(--background, #fff); }
.b-week .b-forecast { background: var(--b-forecast); }
.b-week .b-used { background: var(--primary, #2563eb); }
.b-week .b-guess { background: repeating-linear-gradient(90deg, var(--primary, #2563eb) 0 5px, var(--b-forecast) 5px 8px); }
.b-week > b { inline-size: 2px; inset-block: 1px; background: var(--foreground, #18181b); translate: -1px 0; box-shadow: 0 0 0 2px var(--background, #fff); }
.b-tip {
  position: absolute; z-index: 30; inset-block-start: calc(100% + 4px); inset-inline-start: 0;
  display: none; flex-direction: column; gap: 1px; inline-size: max-content; max-inline-size: 260px;
  padding: 8px 11px; border-radius: 10px;
  background: var(--popover, var(--background, #fff)); border: 1px solid var(--border, #e4e4e7);
  box-shadow: 0 10px 28px -10px rgb(0 0 0 / 40%);
  font-size: 12px; line-height: 17px; color: var(--muted-foreground, #71717a); font-weight: 400; text-align: start; white-space: normal;
}
.b-tip strong { color: var(--foreground, #18181b); font-weight: 600; }
.b-week:hover .b-tip, .b-week:focus-visible .b-tip { display: flex; }
.b-pool { display: flex; flex-direction: column; gap: 3px; min-inline-size: 0; font-weight: 400; text-align: start; }
.b-pool-top { display: flex; align-items: center; gap: 7px; }
.b-pool-top b { font-weight: 600; }
.b-pool-top .b-num { margin-inline-start: auto; font-weight: 500; }
.b-note, .b-state { display: inline-flex; gap: 5px; align-items: flex-start; font-size: 13px; line-height: 18px; }
.b-note .i, .b-state .i { inline-size: 14px; block-size: 14px; margin-block-start: 2px; }
.b-state { font-size: 12px; line-height: 17px; }
.b-state .i { inline-size: 13px; block-size: 13px; }
.b-pools { display: grid; grid-template-columns: repeat(var(--cols, 3), minmax(0, 1fr)); gap: 20px 32px; }

/* The table */
.b-table { inline-size: 100%; border-collapse: collapse; table-layout: fixed; }
.b-table :is(th, td) { text-align: start; vertical-align: top; padding: 0; font-weight: 400; }
.b-table thead :is(th, td) { padding: 0 14px 14px 10px; }
.b-table thead .b-corner { padding-inline-start: 0; }
.b-corner span { display: block; }
.b-corner span:first-child { font-weight: 500; }
.b-corner .b-dim { font-size: 12px; line-height: 17px; }
.b-table thead .b-share-head { padding: 0 8px 14px 0; font-size: 13px; color: var(--muted-foreground, #71717a); }
.b-table .b-share-cell { padding: 5px 0 0; }
.b-table tbody tr > * { border-block-start: 1px solid var(--border, #e4e4e7); }
.b-table tbody th[scope="row"] { padding: 7px 8px 7px 0; }
.b-table .b-sub-row { padding-inline-start: 16px !important; }
.b-table tbody tr:has(> .b-sub-row) > * { border-block-start-color: transparent; }
.b-table tbody td { padding: 2px 6px 2px 0; position: relative; }
.b-table tbody tr.b-under > * { border-block-start: 0; padding: 0; }
.b-under .d-says { padding: 2px 0 14px 22px; }
.b-name { font: inherit; font-weight: 500; cursor: pointer; text-align: start; border-radius: 4px; }
.b-name:hover { text-decoration: underline; text-underline-offset: 3px; }
.b-twist { display: inline-flex; align-items: center; gap: 4px; margin-inline-start: -4px; vertical-align: top; }
.b-twist .i { inline-size: 14px; block-size: 14px; color: var(--muted-foreground, #71717a); }
.b-plain { font-weight: 500; }
.b-dim > .b-plain { font-weight: 400; }
.b-count { display: inline-block; margin-inline-start: 7px; font-size: 12px; color: var(--warning-foreground, #b45309); white-space: nowrap; }
.b-count.b-muted { color: var(--muted-foreground, #71717a); }
.b-cell {
  position: relative; display: grid; gap: 3px; inline-size: 100%; max-inline-size: 250px;
  padding: 5px 28px 6px 10px; border-radius: 8px; font: inherit; text-align: start;
  cursor: pointer; justify-items: start;
}
.b-still { cursor: default; }
.b-typing { padding-inline-end: 6px; }
.b-cell:not(.b-still, :disabled):hover { background: color-mix(in srgb, var(--foreground, #18181b) 5%, transparent); }
.b-pen { position: absolute; inset-inline-end: 9px; inset-block-start: 8px; inline-size: 13px; block-size: 13px; color: var(--muted-foreground, #71717a); opacity: .45; }
:is(.b-cell:hover, .b-cell:focus-visible) .b-pen { opacity: 1; }
.b-cell:disabled .b-pen { opacity: 0; }
@media (hover: none) { .b-pen { opacity: .65; } .b-cell:disabled .b-pen { opacity: 0; } }
.b-mini { position: relative; display: block; inline-size: 100%; block-size: 5px; margin-block: 3px; border-radius: 99px; background: var(--b-track); }
.b-mini > i { position: absolute; inset-block: 0; inset-inline-start: 0; background: var(--primary, #2563eb); border-radius: 99px; }
.b-mini > .b-mini-f { background: var(--b-forecast); }
.b-mini > b { position: absolute; inset-block: -3px; inline-size: 1.5px; background: var(--foreground, #18181b); box-shadow: 0 0 0 1px var(--background, #fff); translate: -1px 0; }
.b-mini > u { position: absolute; inset-block: 0; inset-inline-start: calc(100% + 2px); max-inline-size: 22px; background: var(--info, #2563eb); border-radius: 0 99px 99px 0; text-decoration: none; }
.b-mini:has(> u) > i { border-start-end-radius: 0; border-end-end-radius: 0; }
.b-divider th { padding: 26px 0 8px !important; border: 0 !important; display: table-cell; }
.b-divider th > span { font-weight: 600; }
.b-divider .b-btn { float: inline-end; }
.b-nest { padding: 0 0 12px 18px !important; border: 0 !important; }
.b-empty { color: var(--muted-foreground, #71717a); max-inline-size: 66ch; }
.b-table td.b-empty { padding: 10px 0; }

/* A number that turns into a field */
.b-field {
  display: inline-flex; align-items: center; inline-size: 82px; min-block-size: 30px;
  border: 1px solid var(--b-edge); border-radius: 8px;
  background: var(--background, #fff); padding-inline-end: 9px;
  color: var(--muted-foreground, #71717a); font-size: 14px;
}
.b-field input {
  flex: 1; min-inline-size: 0; border: 0; outline: 0; background: transparent;
  color: var(--foreground, #18181b); font: inherit; font-variant-numeric: tabular-nums;
  padding: 4px 4px 4px 9px;
}
.b-field:focus-within { outline: 2px solid var(--ring, #2563eb); outline-offset: -1px; }
.b-field:has([aria-invalid="true"]) { border-color: var(--error, var(--destructive, #dc2626)); }
.b-field:has([aria-invalid="true"]):focus-within { outline-color: var(--error, var(--destructive, #dc2626)); }
.d-field { inline-size: 68px; min-block-size: 28px; padding-inline-end: 7px; }
.d-field input { padding: 3px 2px 3px 7px; }
.d-num {
  display: inline-flex; align-items: center; min-block-size: 24px; margin-inline: -5px; padding: 1px 5px;
  border-radius: 6px; font: inherit; font-weight: 600; font-variant-numeric: tabular-nums;
  cursor: pointer; text-decoration: underline dotted color-mix(in srgb, currentColor 55%, transparent); text-underline-offset: 4px;
}
.d-num:hover:not(:disabled) { background: color-mix(in srgb, var(--foreground, #18181b) 9%, transparent); }
.d-still, .d-num:disabled { text-decoration: none; cursor: default; }

/* The week as one bar */
.d-wrap { margin-block-end: 43px; }
.d-wrap:has(> .d-says) { margin-block-end: 14px; }
.d-wrap:has(+ .b-place) { margin-block-end: 14px; }
.d-wrap > header { display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; min-block-size: 30px; margin-block-end: 9px; }
.d-where { display: inline-flex; padding: 2px; border-radius: 9px; background: color-mix(in srgb, var(--foreground, #18181b) 6%, transparent); }
.d-where button {
  position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-inline-size: 30px; min-block-size: 26px; padding-inline: 8px; border-radius: 7px;
  font-size: 12px; font-weight: 500;
  color: color-mix(in srgb, var(--muted-foreground, #71717a) 70%, var(--foreground, #18181b));
  cursor: pointer;
}
.d-where [aria-pressed="true"] {
  background: var(--background, #fff); color: var(--foreground, #18181b);
  box-shadow: 0 1px 2px rgb(0 0 0 / 16%), 0 0 0 1px var(--border, #e4e4e7);
}
.d-dot { position: absolute; inset-block-start: 3px; inset-inline-end: 3px; inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--info, #2563eb); }
.d-bar { display: flex; gap: 3px; block-size: 84px; }
.d-part { position: relative; display: flex; flex: 1 1 0; min-inline-size: 0; min-block-size: 0; }
.d-inner { display: flex; gap: 3px; flex: 1; min-inline-size: 0; min-block-size: 0; }
.d-has { flex-direction: column; gap: 3px; }
.d-leaf { position: relative; flex: 1; min-inline-size: 0; min-block-size: 0; border-radius: 6px; background: var(--b-forecast); }
.d-top { flex: 0 0 28px; background: color-mix(in srgb, var(--primary, #2563eb) 20%, transparent); }
.d-epic { background: color-mix(in srgb, var(--primary, #2563eb) 46%, transparent); }
.d-un { background: var(--b-track); }
.d-res { background: var(--b-hatch), color-mix(in srgb, var(--foreground, #18181b) 5%, transparent); }
.d-res .d-text > * { background: var(--background, #fff); border-radius: 5px; padding-inline: 5px; margin-inline: 0; }
.d-new .d-leaf { box-shadow: inset 0 0 0 2px var(--primary, #2563eb); }
.d-own { box-shadow: inset 0 0 0 1.5px var(--info, #2563eb); }
.d-fill { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: color-mix(in srgb, var(--primary, #2563eb) 38%, transparent); }
.d-un .d-fill { background: color-mix(in srgb, var(--foreground, #18181b) 14%, transparent); }
.d-text {
  position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center;
  align-items: flex-start; gap: 1px; padding: 4px 11px; font-size: 13px; line-height: 18px;
}
.d-top .d-text { flex-direction: row; justify-content: flex-start; align-items: center; gap: 9px; }
.d-name { max-inline-size: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.d-edge {
  position: absolute; z-index: 3; inset-block: 0; inset-inline-end: -14px; inline-size: 25px;
  cursor: ew-resize; touch-action: none; border-radius: 6px;
}
.d-edge::after {
  content: ""; position: absolute; inset-inline-start: 10px; inset-block: 22%; inline-size: 5px;
  border-radius: 99px; background: var(--foreground, #18181b); box-shadow: 0 0 0 2px var(--background, #fff); opacity: .62;
}
.d-edge:is(:hover, :focus-visible, :active)::after { opacity: 1; inset-block: 8%; }
.d-has > .d-edge::after { inset-block: 4px auto; block-size: 20px; }
.d-has > .d-edge { inset-block: 0 auto; block-size: 28px; }
.d-back { inset-inline: -14px auto; }
.d-shut:not(.d-tall) .d-back { inset-inline-start: 6px; }
.d-shut:not(.d-tall) > .d-part:nth-last-child(3) > .d-edge { inset-inline-end: 0; }
.d-shut:not(.d-tall) .d-res .d-text { padding-inline-start: 34px; }
.d-shut.d-tall .d-back { inset-block-start: -13px; inset-inline-end: 30%; }
.d-tall { flex-direction: column; block-size: 420px; }
.d-tall .d-has { flex-direction: row; }
.d-tall .d-inner { flex-direction: column; }
.d-tall .d-part { min-block-size: 34px; }
.d-tall .d-top { flex: 0 0 38%; }
.d-tall .d-top .d-text { flex-direction: column; justify-content: center; align-items: flex-start; gap: 1px; }
.d-tall .d-leaf:not(.d-top) .d-text { flex-direction: row; justify-content: space-between; align-items: center; }
.d-tall .d-fill { inset: 0 0 auto; }
.d-tall .d-edge { inset: auto 0 -13px auto; inline-size: 64px; block-size: 24px; cursor: ns-resize; }
.d-tall .d-edge::after { inset: 9px 10px auto; inline-size: auto; block-size: 5px; }
.d-tall .d-has > .d-edge { inset: auto auto -13px 0; inline-size: 38%; block-size: 24px; }
.d-tall .d-has > .d-edge::after { inset: 9px 30% auto; block-size: 5px; }
.d-tall .d-back { inset: -13px 0 auto auto; }
.d-says { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 20px; min-block-size: 28px; margin-block-start: 9px; font-size: 13px; line-height: 19px; }
.d-lines { flex: 1 1 340px; display: grid; gap: 3px; max-inline-size: 92ch; }
.d-lines b { font-weight: 600; }
.d-says > p { flex: 1 1 300px; }
.d-wrap > .d-says { min-block-size: 32px; }
.b-under .d-says { margin-block-start: 0; }
.d-none .d-text { display: none; }
.d-tiny .d-name { display: none; }
.d-tiny .d-text { padding-inline: 0; align-items: center; }
.d-tiny .d-num { margin: 0; }
.d-tall .d-tiny .d-name { display: block; }
.d-tall .d-none .d-text { display: flex; }
.d-tall .d-tiny .d-text { padding-inline: 11px; }
.d-strip { display: none; gap: 2px; block-size: 18px; }
.d-strip i { flex: 1 1 0; min-inline-size: 0; border-radius: 3px; background: var(--b-forecast); }
.d-strip .d-epic { background: color-mix(in srgb, var(--primary, #2563eb) 46%, transparent); }
.d-strip .d-un { background: var(--b-track); }
.d-strip .d-res { background: var(--b-hatch); }
.d-strip .d-new { background: var(--primary, #2563eb); }

/* Forms that open in place */
.b-place { margin-block: 4px 20px; padding: 14px; border-radius: 12px; border: 1px solid var(--b-edge); background: var(--card, var(--background, #fff)); }
.b-place-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 16px 28px; align-items: start; }
.b-fields { display: grid; gap: 14px; }
.b-place > footer { margin-block-start: 14px; }
.b-place .d-says { padding: 0; margin-block-start: 8px; }
.b-share-line { display: flex; align-items: center; gap: 10px; }
.b-says { display: grid; gap: 2px; font-size: 13px; line-height: 19px; }
.b-adding { display: block !important; }
.b-adding .b-place { margin-block: 2px 8px; }
.b-new-limit { margin-block: 0 8px; }

.v-box { border: 1px solid var(--b-edge); border-radius: 10px; overflow: hidden; background: var(--background, #fff); }
.v-wrong { border-color: var(--error, var(--destructive, #dc2626)); }
.v-find { display: flex; align-items: center; gap: 8px; padding-inline: 11px; border-block-end: 1px solid var(--border, #e4e4e7); }
.v-find .i { inline-size: 14px; block-size: 14px; }
.v-find input { flex: 1; min-inline-size: 0; min-block-size: 36px; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; }
.v-box:focus-within { outline: 2px solid var(--ring, #2563eb); outline-offset: -1px; }
.v-list { max-block-size: 292px; overflow: auto; padding: 5px !important; }
.v-list label { display: flex; align-items: center; gap: 9px; min-block-size: 30px; padding: 3px 8px; border-radius: 7px; cursor: pointer; }
.v-list label:hover { background: color-mix(in srgb, var(--foreground, #18181b) 5%, transparent); }
.v-list label:has(:disabled) { cursor: default; }
.v-list .i { inline-size: 14px; block-size: 14px; }
.v-name { flex: 0 0 auto; max-inline-size: 45%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.v-sub label { padding-inline-start: 32px; }
.v-note { flex: 1 1 0; min-inline-size: 0; margin-inline-start: auto; font-size: 12px; line-height: 16px; color: var(--muted-foreground, #71717a); text-align: end; }
.v-note.b-warning { color: var(--warning-foreground, #b45309); }
.v-head { padding: 9px 8px 3px; font-size: 12px; color: var(--muted-foreground, #71717a); }
.v-none { padding: 10px 8px; color: var(--muted-foreground, #71717a); }
.v-list input { inline-size: 16px; block-size: 16px; margin: 0; flex: none; accent-color: var(--primary, #2563eb); }

/* Lists and sections */
.b-more { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 0 44px; margin-block-start: 12px; }
.b-section { padding-block-start: 26px; scroll-margin-block-start: 4px; }
.b-section > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-block-size: 28px; margin-block-end: 4px; }
.b-list > li { display: flex; align-items: center; gap: 10px; padding-block: 8px; border-block-start: 1px solid var(--border, #e4e4e7); min-block-size: 44px; }
.b-list .b-grow { display: grid; gap: 1px; }
.b-list .b-grow b { font-weight: 500; }
.b-list .b-grow > .b-dim, .b-list > li > .b-dim { font-size: 13px; line-height: 18px; }
.b-list .b-dim > .i { inline-size: 13px; block-size: 13px; display: inline; vertical-align: -2px; margin-inline-end: 4px; }
.b-line-btn { display: flex; align-items: center; gap: 10px; inline-size: 100%; text-align: start; border-radius: 8px; cursor: pointer; padding: 4px 6px; margin: -4px -6px; }
.b-line-btn:hover { background: color-mix(in srgb, var(--foreground, #18181b) 5%, transparent); }
.b-order { inline-size: 20px; text-align: center; font-variant-numeric: tabular-nums; color: var(--muted-foreground, #71717a); }
.b-tools { display: inline-flex; }
.b-uses { display: inline-grid; grid-auto-flow: column; grid-auto-columns: 76px; gap: 8px; font-variant-numeric: tabular-nums; font-size: 13px; }
.b-uses > span { display: inline-flex; gap: 6px; align-items: center; white-space: nowrap; }
.b-small { inline-size: 100%; border-collapse: collapse; }
.b-small :is(th, td) { font-weight: 400; text-align: start; padding: 7px 8px 7px 0; border-block-start: 1px solid var(--border, #e4e4e7); font-variant-numeric: tabular-nums; }
.b-small thead th { color: var(--muted-foreground, #71717a); font-size: 12px; }
.b-small thead th > * { display: inline; vertical-align: -2px; margin-inline-end: 5px; }
.b-code { display: flex; align-items: center; gap: 4px; padding: 2px 2px 2px 10px; border-radius: 8px; background: color-mix(in srgb, var(--foreground, #18181b) 6%, transparent); inline-size: fit-content; max-inline-size: 100%; }
.b-code code { font: 12px/18px ui-monospace, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
.b-join { display: grid; gap: 10px; max-inline-size: 66ch; }
.b-first .b-pools { margin-block: 18px 4px; }
.b-first .d-wrap { margin-block-start: 14px; }

/* An estimate / budget course */
.b-est { padding-block: 10px 4px; }
.b-est-top { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.b-est-top b { font-weight: 600; }
.b-est-top .b-dim { font-size: 13px; }
.b-est-bar { position: relative; display: flex; gap: 0; block-size: 12px; margin-block: 8px 8px; }
.b-est-bar > i { position: relative; }
.b-est-bar > i:nth-of-type(2) { border-start-start-radius: 3px; border-end-start-radius: 3px; }
.b-est-bar > .b-est-track { position: absolute; inset-block: 0; inset-inline-start: 0; background: var(--b-track); border-radius: 3px; }
.b-est-bar > s { position: absolute; inset-block: -2px; inline-size: 2px; background: var(--muted-foreground, #71717a); box-shadow: 0 0 0 1px var(--background, #fff); }
.b-p1 { background: var(--primary, #2563eb); }
.b-p2 { background: color-mix(in srgb, var(--primary, #2563eb) 66%, var(--background, #fff)); }
.b-p3 { background: color-mix(in srgb, var(--primary, #2563eb) 38%, var(--background, #fff)); }
.b-p4 { background: color-mix(in srgb, var(--primary, #2563eb) 16%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary, #2563eb) 55%, transparent); }
.b-est-bar > b { position: absolute; inset-block: -4px; inline-size: 2px; background: var(--foreground, #18181b); box-shadow: 0 0 0 1.5px var(--background, #fff); translate: -1px 0; }
.b-key { display: flex; flex-wrap: wrap; gap: 2px 16px; font-size: 12px; color: var(--muted-foreground, #71717a); }
.b-key li { display: inline-flex; gap: 6px; align-items: center; }
.b-key i { inline-size: 10px; block-size: 10px; border-radius: 2px; }
.b-key b { color: var(--foreground, #18181b); font-weight: 500; }

/* Fields & toast & detail */
.b-f { display: grid; gap: 6px; border: 0; padding: 0; margin: 0; min-inline-size: 0; }
.b-f > :is(label, legend) { font-weight: 500; padding: 0; margin-block-end: 6px; }
.b-f > label { margin: 0; }
.b-f > .b-error { display: flex; gap: 6px; font-size: 13px; line-height: 18px; }
.b-f > .b-error .i { inline-size: 14px; block-size: 14px; margin-block-start: 2px; }
.b-input { min-block-size: 34px; border-radius: 8px; border: 1px solid var(--b-edge); background: var(--background, #fff); color: var(--foreground, #18181b); font: inherit; padding: 5px 10px; inline-size: 100%; }
.b-input:focus-visible { outline: 2px solid var(--ring, #2563eb); outline-offset: -1px; }
.b-input[aria-invalid="true"] { border-color: var(--error, var(--destructive, #dc2626)); }
.b-inline { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.b-inline .b-input { inline-size: auto; }
.b-toasts {
  position: fixed; z-index: 40; inset-block-start: 5px; inset-inline-end: 24px;
  display: flex; flex-direction: column; align-items: flex-end; gap: 6px;
  max-inline-size: calc(100vw - 32px); pointer-events: none;
}
.b-toasts > * { pointer-events: auto; }
.b-toast {
  min-block-size: 40px;
  display: flex; gap: 10px; align-items: center; padding: 5px 7px 5px 14px; border-radius: 12px;
  background: var(--popover, var(--background, #fff)); border: 1px solid var(--border, #e4e4e7);
  box-shadow: 0 14px 34px -12px rgb(0 0 0 / 45%); max-inline-size: 100%;
}
.b-toast > .i { color: var(--success-foreground, #15803d); }
.b-toast.b-toast-error > .i { color: var(--error-foreground, var(--destructive-foreground, #b91c1c)); }
.b-toast-list {
  display: grid; gap: 2px; padding: 6px; border-radius: 12px;
  background: var(--popover, var(--background, #fff)); border: 1px solid var(--border, #e4e4e7);
  box-shadow: 0 14px 34px -12px rgb(0 0 0 / 45%); max-inline-size: 100%;
}
.b-toast-list li {
  display: flex; align-items: center; gap: 10px; padding: 3px 4px 3px 8px;
  font-size: 13px; line-height: 18px;
}
.b-toast-list li > span { flex: 1; min-inline-size: 0; }
.b-skel { display: block; block-size: 12px; margin-block: 4px; border-radius: 6px; background: var(--b-track); }
.b-skel-bar { block-size: 12px; }
@media (prefers-reduced-motion: no-preference) {
  .b-skel { animation: b-pulse 1.6s ease-in-out infinite; }
  @keyframes b-pulse { 50% { opacity: .5; } }
}
.b-detail { display: grid; gap: 16px; padding: 4px 0 18px 22px; max-inline-size: 980px; }
.b-detail h3 { font-size: 13px; font-weight: 600; line-height: 20px; margin: 0; }
.b-detail-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px 20px; }
.b-detail-top .b-acts { flex: none; }
.b-course { max-inline-size: 720px; }
.b-link { font: inherit; color: inherit; text-align: start; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); cursor: pointer; border-radius: 4px; }
.b-pool .b-link { font-size: 12px; line-height: 17px; color: var(--muted-foreground, #71717a); inline-size: fit-content; }
.b-strong { font-weight: 500; }
.b-link:is(:disabled, [aria-disabled="true"]) { opacity: .55; cursor: default; }
.b-link[aria-busy="true"] { opacity: 1; }
.b-promo { display: grid; gap: 7px; margin-block-start: 4px; font-size: 13px; line-height: 18px; }
.b-promo .b-input { min-block-size: 30px; font-size: 13px; }
.b-envs > li { align-items: flex-start; }
.b-envs > li > .i { margin-block-start: 3px; }
.b-envs .b-grow { gap: 4px; }
.b-agents { display: grid; gap: 4px; margin: 2px 0; padding: 0; list-style: none; font-size: 13px; line-height: 18px; }
.b-agents li { display: grid; grid-template-columns: 14px 96px 1fr; gap: 1px 7px; align-items: center; }
.b-agents .b-state { justify-self: start; }
.b-todo { grid-column: 3; color: var(--muted-foreground, #71717a); font-size: 12px; line-height: 17px; display: grid; gap: 4px; }
.b-todo .b-code { color: var(--foreground, #18181b); }
.b-links { display: flex; gap: 14px; margin-block-start: 4px; }
.b-links .b-link { min-block-size: 26px; font-size: 13px; }
.b-tag { font-size: 12px; font-weight: 400; color: var(--muted-foreground, #71717a); margin-inline-start: 8px; }
.b-in { rotate: 180deg; }
.b-needs { font-size: 13px; font-weight: 500; white-space: nowrap; }
.b-switch {
  display: inline-flex; align-items: center; gap: 8px; min-block-size: 28px; padding-inline: 4px;
  font: inherit; font-size: 13px; cursor: pointer; border-radius: 8px;
}
.b-switch > i {
  inline-size: 28px; block-size: 16px; border-radius: 99px;
  background: color-mix(in srgb, var(--foreground, #18181b) 32%, transparent);
  padding: 2px; transition: background-color .15s;
}
.b-switch > i::before { content: ""; display: block; inline-size: 12px; block-size: 12px; border-radius: 99px; background: #fff; transition: translate .15s; }
.b-switch[aria-checked="true"] > i { background: var(--primary, #2563eb); }
.b-switch[aria-checked="true"] > i::before { translate: 12px 0; }
.b-switch:disabled { opacity: .55; cursor: default; }
@media (prefers-reduced-motion: reduce) { .b-switch > i, .b-switch > i::before { transition: none; } }
.b-loan { display: flex; flex-wrap: wrap; gap: 2px 18px; margin-block-start: 6px !important; font-size: 13px; line-height: 18px; color: var(--muted-foreground, #71717a); font-variant-numeric: tabular-nums; }
.b-loose { padding-block: 0 4px; max-inline-size: none; }

/* Mobile card rows */
.c-rows { display: grid; }
.c-row { border-block-start: 1px solid var(--border, #e4e4e7); padding-block: 9px 10px; }
.c-row.b-sub-row { padding-inline-start: 0 !important; }
.c-top { display: flex; align-items: center; gap: 6px; min-block-size: 28px; }
.c-row.b-sub-row .c-top { padding-inline-start: 18px; }
.c-uses { display: grid; gap: 1px; }
.c-use { display: grid; grid-template-columns: 22px minmax(0, 1fr); align-items: start; padding-inline-start: 18px; }
.c-use > :first-child { margin-block-start: 6px; }
.c-use .b-cell { grid-template-columns: 100px minmax(40px, 1fr); align-items: center; gap: 0 10px; padding: 3px 26px 3px 4px; max-inline-size: none; min-block-size: 28px; }
.c-use .b-cell > .b-state { grid-column: 1 / -1; }
.c-use .b-pen { inset-block-start: 7px; }
.c-row .d-says { padding: 4px 0 8px 18px; }
.c-row .b-detail { padding-inline-start: 18px; }

/* Container queries for narrow / phone width */
@container page (max-width: 720px) {
  .b-pools { grid-template-columns: 1fr; gap: 16px; margin-block: 22px 0; }
  .b-more { grid-template-columns: minmax(0, 1fr); }
  .b-place-grid { grid-template-columns: minmax(0, 1fr); }
  .b-place { padding: 12px; }
  .b-detail-top { flex-direction: column; align-items: stretch; }
  .b-loose .b-detail-top > span { display: none; }
  .d-wrap > header h2 { flex: 1; }
  .d-where { order: 3; }
  .d-where button { min-block-size: 32px; min-inline-size: 40px; }
  .b-projects > li { flex-wrap: wrap; gap: 4px 10px; }
  .b-projects .b-uses { order: 3; flex: 1 1 100%; }
  .b-gap { display: none; }
  .b-nest { padding: 0 !important; }
  .b-btn { min-block-size: 32px; }
  .b-square { inline-size: 32px; }
  .b-line-btn .b-state { flex: none; }
  .d-num { min-block-size: 32px; }
  .d-field { min-block-size: 32px; }
  .b-alert { align-items: flex-start; flex-wrap: wrap; }
  .b-alert p { flex: 1 1 200px; }
  .b-ready li { align-items: flex-start; flex-wrap: wrap; }
  .b-ready .b-grow { flex: 1 1 180px; }
  .d-strip { display: flex; }
  .b-todo { grid-column: 2 / -1; }
  .c-use .b-mini { inline-size: calc(100% - 16px); }
  .b-course { max-inline-size: none; }
  .b-line-btn { display: grid; grid-template-columns: 16px 1fr auto 16px; gap: 2px 10px; }
  .b-line-btn > .b-grow { grid-column: 2 / 4; }
  .b-line-btn > .i:last-child { grid-column: 4; grid-row: 1; }
  .b-line-btn > .b-state { grid-column: 2; grid-row: 2; justify-self: start; }
  .b-line-btn > .b-needs { grid-column: 3; grid-row: 2; }
}
/* Thread details card */
.w { display: grid; gap: 7px; font-size: 13px; line-height: 18px; padding: 6px 10px 2px; max-inline-size: 100%; }
.w-head { display: flex; gap: 7px; align-items: flex-start; font-weight: 600; }
.w-head .i { inline-size: 15px; block-size: 15px; margin-block-start: 1.5px; }
.w-head .b-num { margin-inline-start: auto; font-weight: 500; color: var(--muted-foreground, #71717a); }
.w > .b-dim { font-size: 12px; line-height: 17px; }
.w-why { display: grid; gap: 3px; }
.w-uses { display: grid; gap: 1px; padding-block: 2px; }
.w-use { display: grid; grid-template-columns: minmax(0, auto) minmax(24px, 1fr) auto; gap: 10px; align-items: center; min-block-size: 22px; font-size: 12px; }
.w-use > span { color: var(--muted-foreground, #71717a); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.w-use strong { font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; }
.w-use > i { block-size: 3px; border-radius: 99px; background: color-mix(in srgb, var(--muted-foreground, #71717a) 30%, transparent); }
.w-use > i b { display: block; block-size: 100%; border-radius: 99px; background: color-mix(in srgb, var(--foreground, #18181b) 80%, transparent); }
.w-use .b-tone { background: var(--warning, #d97706); }
.w-plain { grid-template-columns: 1fr auto; }
.w-over { display: grid; margin-inline: -8px; }
.w-over > p { display: flex; align-items: baseline; gap: 6px; padding: 2px 8px 4px; }
.w-over > p b { font-weight: 600; }
.w-over > p .b-dim { font-size: 12px; }
.w-over > .b-line { justify-content: flex-start; padding: 4px 8px 8px; }
.w-over > .w-press-box { padding: 4px 8px 8px; display: grid; gap: 6px; }
.w-amount {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  inline-size: 100%; min-block-size: 32px; padding: 4px 8px; border-radius: 8px;
  text-align: start; cursor: pointer; border-block-start: 0;
}
.w-amount:hover:not([aria-disabled="true"]) { background: color-mix(in srgb, var(--foreground, #18181b) 6%, transparent); }
.w-amount b { font-weight: 600; }
.w-amount > span { display: inline-flex; gap: 8px; align-items: baseline; min-inline-size: 0; }
.w-amount small { font-size: 12px; color: var(--muted-foreground, #71717a); font-variant-numeric: tabular-nums; flex: none; }
.w-amount[aria-disabled="true"] { cursor: default; opacity: .5; background: none; }
.w-amount[aria-busy="true"] { opacity: 1; }
.w-over .w-amount { box-shadow: inset 0 0 0 1px var(--b-edge); background: var(--background, #fff); }
.w-over .w-amount + .w-amount, .w-over .b-another { margin-block-start: 4px; }
.w-over .w-amount:hover:not([aria-disabled="true"]) { background: color-mix(in srgb, var(--foreground, #18181b) 6%, var(--background, #fff)); }
.w-over .w-amount.w-first { box-shadow: inset 0 0 0 1.5px var(--primary, #2563eb); }
.w-go { align-items: flex-start !important; gap: 7px !important; }
.w-go > :first-child { margin-block-start: 2px; }
.w-go-text { display: grid; gap: 1px; min-inline-size: 0; }
.w-go-model { font-size: 12px; line-height: 16px; color: var(--muted-foreground, #71717a); font-weight: 400; overflow-wrap: anywhere; }
.b-another { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; }
.w-over .b-another { padding-inline: 8px; }
.w-ask { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; padding-block: 2px; }
.w-need { display: grid; gap: 2px; font-size: 12px; line-height: 17px; padding-block: 2px; }
.w-need b { font-weight: 600; color: var(--foreground, #18181b); }
.w-pad { display: flex; flex-wrap: wrap; gap: 6px; padding-block-start: 2px; }
.w-label {
  display: flex; align-items: center; gap: 7px; min-block-size: 28px;
  margin-inline: -4px; padding: 3px 4px; border-radius: 8px; cursor: pointer; text-align: start;
}
.w-label:hover:not(:disabled) { background: color-mix(in srgb, var(--foreground, #18181b) 5%, transparent); }
.w-label .i { inline-size: 14px; block-size: 14px; color: var(--muted-foreground, #71717a); }
.w-label span { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.w-label em { font-style: normal; font-size: 12px; color: var(--muted-foreground, #71717a); text-decoration: underline; text-underline-offset: 3px; flex: none; }
.w-label:disabled { opacity: .6; cursor: default; }
.w-form { display: grid; gap: 10px; padding-block: 4px 6px; }
.w-form .b-f > label { font-size: 12px; margin: 0; }
.w-form .b-input { min-block-size: 30px; font-size: 13px; }
.b-check { display: flex; gap: 9px; align-items: flex-start; font-size: 12px; line-height: 17px; cursor: pointer; }
.b-check input { inline-size: 16px; block-size: 16px; margin: 1px 0 0; accent-color: var(--primary, #2563eb); flex: none; }

@media (max-width: 640px) {
  .b-field, .b-field input, .b-input, .v-find input { font-size: 16px; }
  .d-field { inline-size: 76px; }
  .b-toasts { inset-inline: 52px 8px; inset-block-start: 5px; align-items: stretch; }
  .b-toast { font-size: 13px; line-height: 17px; }
  .v-list label { min-block-size: 38px; }
  .w-amount { min-block-size: 40px; }
  .w-label { min-block-size: 36px; }
}
`;
