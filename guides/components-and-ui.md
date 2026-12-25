# Component Development

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere and says when to come here.

## Design tokens and Tailwind

The Tailwind configuration is in `app/globals.css`. There is no
`tailwind.config.ts`. Each color has a light value in `:root` and a dark value
in `.dark`, for example `--bg-primary`. The `@theme inline` block gives each
one a utility name: its `--color-*` variable for `--bg-primary` makes
`bg-surface`. The block also holds the font family, the soft shadow and the
13px text size. To add a token, add the variable to `:root` and to `.dark`,
then add a `--color-*` variable for it to `@theme inline`. Use `inline`: then
the utility holds `var(--bg-primary)`, and the `.dark` value applies.

`@custom-variant dark (&:is(.dark *))` makes `dark:` follow the `.dark` class
on `<html>`, not the OS setting. Keep `:is()`: it is the selector that the
old `darkMode: "class"` made. With `:where()`, a `dark:` class has less
specificity than a `hover:` or `focus:` class, and loses to it.

Tailwind finds class names in every file of the repository that git does not
ignore, this guide too. Do not write a theme variable name (two hyphens, then
the name) or an unused utility name in a guide or a test: Tailwind then adds
it to the build.

## UI Component Library
Located in `/components/ui/`:
- `Button.tsx`, `Input.tsx`, `Select.tsx`, `Tabs.tsx` - Form controls. Each form control has an accessible name: give `Input`, `Select`, `Textarea` and the autocompletes a `label`, with `labelHidden` when a visible text (a column name, a group title) already names the control for sighted users. A placeholder is not a name. In a row of a list or table, put the row in the name ("Debit, line 2", "New price for VTI"). Do not give a control a fixed `id`: `Input`, `Select` and `Textarea` make their own, and the register keeps two transaction forms mounted (the quick-entry row and the edit modal), where two equal ids make a label point to the wrong field
- **A row that opens on a click also has a button.** A click handler on a row, with no control in it, is a mouse-only path. Put a real `<button>` in the row (with `aria-expanded` when it opens and closes a group, or an `aria-label` that has the row in it, such as "Edit price of Dec 7, 2026"), keep the row click as a pointer shortcut, and stop the click of the button from reaching the row. A control that shows only on hover must also show when it has the focus and where the device cannot hover, and must not take a pointer event while it is invisible: `ReportTable.tsx`, the price and stock split rows of the security page, and the Inactive checkbox of the Chart of Accounts are the examples
- **Each page sets its document title.** A page calls `usePageTitle(name)` from `/hooks/usePageTitle.ts` with the same name as its main heading; the title is then "name | book | Counterpoise". A page that waits for the name (an account, a payee) gives `undefined` until it has one. The book layout puts the book name into `lib/page-title.ts`, which imports nothing, because the login page is in the first chunk. `tests/e2e/page-titles.spec.ts` loads every page and reads its title, and checks that the login load requests no book code and no WASM; a new page file needs a row there
- **Do not remove an outline.** A focus ring that is a box-shadow keeps a transparent outline (`outline: 2px solid transparent`, or the Tailwind utility that the primitives use): forced colors mode removes the box-shadow and paints the outline. `tests/e2e/forced-colors-focus.spec.ts` tabs to controls in forced colors mode and compares the pixels with and without the focus
- `Modal.tsx` - Native `<dialog>` opened with `showModal()`, the title as its label, focus on its first field (or on the dialog with `initialFocus="dialog"`), Tab kept inside, focus back to the opener on close. With `confirmDiscard`, Escape, the backdrop and ✕ ask "Discard changes?" once a field changed, a custom control reported a pick (`useMarkModalTouched()`), or a button in the body was clicked (mark a button that changes nothing `data-modal-neutral`). The backdrop closes only on a press that starts and ends on it (`useBackdropDismiss.ts`): a drag that selects text in a field and ends on the backdrop does not close. A new overlay with a backdrop uses that hook, not a bare `onClick` target test. Escape closes the modal only when no control in it used the key: a control that closes its own list, calendar or panel on Escape calls `preventDefault()`, and the modal reads `defaultPrevented`; it also ignores the Escape that cancels an IME composition. While any Modal is open, keyboard shortcuts stand down except those with `inModal: true` (`isModalOpen()`)
- `Drawer.tsx` - A panel that slides in from a side on the phone layout (the mobile menu, the accounts list of the register). It is a native `<dialog>` opened with `showModal()`: the browser makes the page inert, keeps Tab in the panel, closes on Escape and gives the focus back to the opener. The keyboard shortcuts stand down while one is open (`isDrawerOpen()`). Give it a `label` and a `closeLabel`. The `<dialog>` element stays mounted while closed, because `close()` gives the focus back only for a dialog that is in the document. Close the drawer when the layout leaves the phone range; do not hide it with a breakpoint class, or the page stays inert behind a dialog that nobody can see. jsdom has no `showModal()`: `tests/setup-dom.ts` has a stand-in, and the inert page and the Tab trap need a real browser to check
- `Card.tsx` - Card layout
- `Toast.tsx` - Error notifications stay until dismissed. Hovering or focusing a timed notification pauses dismissal. The notification stack moves inside an open dialog. A failure that the user did not see happen (a row change that reverts, a "load more") gets `toast.error(toMessage(error, "Failed to ..."))`, not only `console.error`; a delete gets `toast.success`. `toast.success(message, { label, onAction })` adds a button and keeps the toast 8 s; a transaction delete uses it for Undo (`useTransactionUndo`, which posts `recreateBody()` of the deleted transaction: a new ID, no Plaid link)
- `ConfirmProvider.tsx` - `const confirm = useConfirm(); if (!(await confirm({ title, body, confirmLabel }))) return;`. It opens `ConfirmModal` above any open Modal. Do not use `window.confirm`: it ignores the theme and cannot format what it is about to destroy. Outside the provider (a component test that renders bare) it falls back to `window.confirm`, so such a test can stub that; an e2e test clicks the button in the dialog by its title
- `DateRangeFilter.tsx` - Date range filtering
- `DateInput.tsx` - Date input field. Its calendar opens above the field when the space below is too small (`lib/dropdown-placement.ts`)
- `Skeleton.tsx`, `LoadingRegion.tsx` - Loading placeholders. Draw each shape with `Skeleton`, not a div with a background class: its `skeleton` class is the hook of the forced colors rule in `app/globals.css`, without which forced colors paints the shape in the page color and the page looks empty. Put the shapes in a `LoadingRegion` with a `label` ("Loading accounts"): the shapes are empty, so the region makes them busy, inert and hidden from assistive technology, and a status element before them says what loads. The status renders empty and gets its text a moment later, because a live region reads a change and not the text it arrives with. `tests/e2e/loading-skeleton.spec.ts` checks both in a real browser
- `EmptyState.tsx` - Empty state displays
- `Textarea.tsx` - Multi-line text input
- `FieldError.tsx` - The error state of `Input`, `Select` and `Textarea` (see [Errors in forms](#errors-in-forms)) and `ErrorMark`, the icon and the hidden words "Error:" that mark an error message without color
- `AccountAutocomplete.tsx` - Account selection with type-ahead search
- `PayeeAutocomplete.tsx` - Payee selection with search
- `SecurityAutocomplete.tsx` - Security selection with search
- `useCombobox.ts` - The keyboard, focus and ARIA of the three autocompletes: the input is a `combobox` that names the highlighted option with `aria-activedescendant`; the options are `role="option"` with `tabIndex={-1}`, so Tab goes to the next field and a press on an option keeps the focus in the input; the highlighted option scrolls into view; a blur closes the list after 200 ms unless the focus comes back. The list opens above the input when the space below, to the screen edge or to the edge of a scroll container such as the modal body, is too small (`measureDropdown()` in `lib/dropdown-placement.ts`); the component reads `combobox.placement` for its classes, and no caller chooses the side. A test finds an option with `getByRole("option", { name })` and the field with `getByRole("combobox")` or its label (the list is "<label> options"). A new autocomplete uses this hook
- `CategoryIcon.tsx` - Renders a resolved category icon in a fixed-width box; the only component that knows an icon is an emoji
- `AccountTypeIcon.tsx` - A gray line drawing of an asset or liability account's kind (bank, card, investment, cash, loan, else a wallet), in the same box as `CategoryIcon`. `AccountAutocomplete` shows the picked account's mark in the field and keeps the box on every list row, empty when an account has neither, so the names line up; an inherited emoji is faded in the list

## Feature Components
Organized by domain:
- `/components/accounts/` - Account management (AccountList, AccountForm, AccountCard, PositionsTable, IconPicker)
- `/components/transactions/` - Transaction forms and lists (TransactionForm, TransactionList, RegisterRow, RowMenu, SplitEditor, InvestmentPositionsSection, NoteIndicator)
- `/components/securities/` - Security management (SecurityForm, PriceHistoryEditForm, StockSplitEditForm, UpdatePricesModal, AllocationChart)
- `/components/reports/` - Financial reports (ReportConfigPanel, ReportTable, ReportChart, RealizedGainsChart)
- `/components/charts/` - Chart components (see [Charts](#charts))
- `/components/dashboard/` - Dashboard cards (NetWorthCard)
- `/components/sync/` - Plaid sync (ReconciliationModal)
- `/components/layout/` - Navigation (BookNavbar, PriceEntryPill)
- `/components/ThemeProvider.tsx` - Root theme provider. The "This device" group of the settings page sets the theme
- `/components/settings/` - The settings page (`SettingsPage`), at `/b/:bookId/settings` and `/settings`. It has three groups, each named with its scope: **This book** (Features, General, Members, Delete; only inside a book), **Account** (profile, password, passkeys, API keys, connected apps) and **This device** (theme, save chord). Each section has an id, so a link can open it (`/b/1/settings#features`). `/account` redirects to `/settings#account`.
  - To add an optional book feature, add it to `BOOK_FEATURES` in `/lib/features.ts` and render its component in `BookFeaturesSettings`. Its settings GET must return `{ enabled, configured }`. The feature then shows a "New" badge for 60 days from the first time a user who can write sees it in a browser, and the navbar and the "Features" item of the side menu show a dot (`useNewFeatureDot`) while it is new, off, configured and the user can write. A feature with a second switch is on when one of its switches is on (`isFeatureOn`). Reading the Features section clears the dot in that browser: the section must be the active one (`useActiveSection`), so a page opened at `#api-keys` keeps the dot. `isFeatureNew` only reads; `recordFirstSeen` starts the 60 days, from an effect.
  - The side menu marks the active section with `aria-current="location"`. A page opened at a section holds that section in place while content above it loads, until the first user action or the first scroll that moves the section.
- `/components/KeyboardShortcutProvider.tsx` + `/components/ui/KeyboardShortcutOverlay.tsx` - Global keyboard shortcut system. Register shortcuts in client components via `useRegisterShortcuts()` from `/hooks/useRegisterShortcuts.ts`; press `?` to view the overlay.
  - A shortcut's `category` is typed from `SHORTCUT_CATEGORIES` in the provider, which is also the order the overlay lists categories in. **One list, on purpose.** The overlay used to keep a second ordering array and *filter* through it, so a category registered but not listed there lost its shortcuts with no error — the price entry pill's `P` never appeared in the overlay for that reason. Adding a category means adding it to `SHORTCUT_CATEGORIES`; nothing else compiles until you do.
- `/components/ReportIssueModal.tsx` - In-app issue reporting (writes to the `issue_reports` table, which is read when triaging reports)
- `/components/transactions/PlaidBanner.tsx` - Banner shown on transactions linked to a Plaid reconciliation row

## Errors in forms

A user who cannot see the color red, and a screen reader user, must also get
each error. These rules apply:

- **A field error is linked to its field.** Give `error` to `Input`, `Select`
  or `Textarea`. The primitive gives the message an id from `useId()`, sets
  `aria-invalid` on the control, and adds the id after the caller's
  `aria-describedby` (it does not replace it: the Amount field of the
  register names its range hint there). The message starts with `ErrorMark`.
  A field that is wrong but has no message of its own (the message is in a
  toast or in the form's error block) gets `aria-invalid` from the caller;
  the primitive then shows the error border. Remove the mark when the user
  changes the field.
- **A failed check moves the focus to the field.** A toast goes away, and the
  focus stays on the submit button. So the transaction form keeps its toast,
  and also moves the focus to the field that the check names (From, To,
  Amount, or line 1 of a journal entry that does not balance) and marks it
  invalid until its next change: `buildSimpleEntry()` returns the `field`
  with the message. `AccountAutocomplete` takes `invalid` and a `ref`, and
  `SplitEditor` takes `invalid` and `firstAmountRef` for this. The fields
  are disabled while a submit runs, so the focus moves in an effect after
  `saving` is false, as the focus after a save does. A check of the
  investment entry gives a toast only: it names no single field.

- **A form error is an alert.** The error of a submit, a load or a panel
  goes in `FormError` (`components/ui/FormError.tsx`): a `role="alert"`
  that mounts with its message, with `ErrorMark`. Clear the message when
  the next submit starts, so that the same message mounts again and a screen
  reader says it again. `useFormError()` holds the message, and with
  `show(message, field)` it also marks the field that a check names,
  links it to the alert in `aria-describedby`, and moves the focus to it;
  `changed(field)` removes the mark. The sign-in, registration, password,
  username, passkey, API key, connected apps, price edit and reconciliation errors
  use it. `RenamePayeeDialog` and the settings of the book features have
  their own `role="alert"` text.

## The register keyboard

The register's desktop table is one tab stop: the row that last had the focus,
else the first. On a row, Up and Down (and Home, End) move between rows, Enter
opens it (the editor, the recurring rule, or the pending Plaid row), R toggles
Reconciled, and Shift+F10 or the menu key opens the row menu. The menu takes
the focus, Up and Down move in it, Escape and Tab close it, and the focus goes
back to the row. A row ignores a key with Cmd, Ctrl or Alt, and a key that a
page shortcut took (`defaultPrevented`, such as the R of "g r"). The editor of
a Simple transaction can change to Journal; no other mode change is allowed in
an edit, because it could drop splits.

A row has `scroll-mt-11`, because the sticky header covers the top of the
scroll area: without the margin, Up puts the focused row behind the header.
If the header gets taller, the margin must grow with it.

## Key handlers and IME composition

A `keydown` handler on a text field that acts on Enter, Escape or an arrow key
must first call `isImeComposing()` from `lib/ime.ts`. A user who types
Japanese, Chinese or Korean confirms a candidate with Enter, and that Enter
must not save, select or submit. `isComposing` alone is not sufficient: Safari
reports it as false on the confirming Enter, so the helper also reads key code
229. A handler in a form calls `preventDefault()` on that Enter, so that the
form does not submit. A shortcut with a modifier (Cmd+Enter, Alt+Enter) needs
no check. `useCombobox`, `NewExpenseSubflow`, `SplitEditor`, `PriceEntryPill`
and `DateInput` have the check.

### Register rendering

`TransactionList` draws each row with `RegisterRow` (desktop) or
`RegisterCard` (phone), in `RegisterRow.tsx`. Both are memoized. The rows
share one `RegisterRowContext` object, which the list makes with `useMemo`; a
new context draws every row again. Thus each value in the context, and each
row prop, must keep its identity while it does not change: a callback goes in
`useCallback`, and a row gets primitives (its balance, the date of the row
above it, whether it is the tab stop), not a new object. The row menu
(`RowMenu.tsx`) keeps its open state and its position itself, and the list
opens it through a ref. To open or close the menu thus draws no row, and to
move the focus draws only the two rows whose tab stop changes.
`tests/components/transactions/RegisterRowRender.test.tsx` counts the row
renders: a change that makes every row draw again fails it.

## Pages and routing
- Every page and component runs in the browser. No page renders on the server. Vite builds the client, and the Rust server serves it as static files (see [architecture.md](architecture.md))
- Some files still start with `"use client"`. Vite ignores the directive
- Pages fetch their data in the browser through `/lib/api-client.ts`
- To add a page, put it in `app/` at its URL path and add its route to `client/routes.tsx`
- Import `Link` and the router hooks from `/lib/navigation.tsx`, never from `react-router`. ESLint refuses that import outside `client/**` and the two layout routes
- Use `useBookId()` from `/hooks/useBookId.ts` for current book ID; `useIsMobile()` from `/hooks/useIsMobile.ts` for responsive logic; `useRegisterShortcuts()` from `/hooks/useRegisterShortcuts.ts` for keyboard shortcut registration


### State in the URL

A filter or a period that the user sets belongs in the URL, so that a reload,
Back and a copied link keep it. Read it from `useSearchParams()` with
`dateParam`, `idParam` or `choiceParam` from `lib/url-state.ts`, and change it
with `useQueryUpdate()`, which replaces the history entry and keeps the scroll
position. The register keeps `startDate`, `endDate` and `payeeId` (its account
links keep them through `AccountList`'s `keepQuery`); the income statement
keeps `period`, `from` and `to`; realized gains `from`, `to` and `accountId`;
the report builder its whole config. The register also keeps, per book,
account and filter set, the rows it loaded and its scroll offset in
sessionStorage (`registerView:*`, `useTransactionsPageData`): Back, a
reload or a return to an account loads that many rows (at most 500) and
scrolls back. The hook scrolls in a layout effect after the commit that shows
the rows. Do not move this step to an animation frame: a frame can come before
that commit, while the page still shows its loading state, and the offset is
then lost. At `pagehide` the page saves the offset of the
register element itself, because the scroll event of the last scroll can come
after `pagehide`. A highlight link (`?highlight=`) scrolls to its row instead. The
register asks for its rows with `registerAccountId`: the server adds the cash
account of an investment account, so the request starts with the account list
and does not wait for it. Do not make that request depend on the account list
again; on a slow connection that costs one more round trip. The register and
the book providers get their request URLs from `lib/first-requests.ts`,
because the route loader starts the same requests early
([architecture.md](architecture.md)). Do not build one of those URLs in
place: a different text gets no early answer. A component test of such a page mocks
the router with `memoryLocation()` from `tests/helpers/navigation.tsx`.
## Shared calculations in the browser

Client components import `lib/wasm-client.ts` for accounting, account-tree,
recurrence, expression, and formatting calculations. It preserves the previous
TypeScript call signatures while calling the `ledger-core` WebAssembly build.
Account names and descendant IDs are calculated in one WASM call per account
list, then read from memoized maps in render loops. Settled transaction dates
return directly from their stored value; floating dates send only their date
and floating flag to WASM. Currency and investment values that cannot be
represented by Rust `i64` use the pure TypeScript format or arithmetic helper,
so editing an amount never throws during render.
The book loader starts streaming a hashed WASM file. Initialization finishes
before the first component that imports the core renders. Amount fields can
therefore validate each keystroke without waiting for a network request. The
Rust server links the same `ledger-core` crate, so the browser and the API
calculate with one implementation.

Bundle measurement on 2026-09-25, with the Next build of that date: summing
the uncompressed `.js` files under `.next/static/chunks` after `npm run build` gave 1,696,161 bytes before the
WASM adapter, 3,865,616 bytes in the first WASM build, and 3,563,510 bytes
after the release profile and `wasm-opt` changes. The optimized build is
1,867,349 bytes above the TypeScript-only baseline and 302,106 bytes below
the first WASM build. This is the sum of all generated chunks, not the
transfer size of one page. The inline WASM accounts for most of the increase.

- 2026-10-02, charts wave 1: the shared chart chunk, `useChartSize`, is
  20,637 bytes (gzip 8,436). Only the dashboard and the custom report chunks
  load it. The dashboard chunk also grows by its own d3 code (the time scale,
  the line and the bisector) and its chart code: from 5,995 to 28,180 bytes.
  The custom report chunk grew from 12,639 to 21,735 bytes. The entry chunk is
  650,903 bytes, 91 bytes more than the 650,812 bytes before.
- 2026-10-07, charts wave 2: sizes are raw bytes and gzip (`gzip -9`) of the
  files in `build/assets` after `npm run build`. "Before" is `dev` at the
  branch point of the wave, built in a clean worktree. The page chunks:

  | Chunk | Before | After |
  | --- | --- | --- |
  | Dashboard | 28,831 (gzip 9,491) | 15,576 (gzip 5,296) |
  | Security detail | 24,693 (gzip 5,311) | 26,468 (gzip 5,992) |
  | Payee detail | 5,216 (gzip 1,929) | 7,084 (gzip 2,604) |
  | Income statement | 6,632 (gzip 2,354) | 11,179 (gzip 3,895) |
  | Transactions | 36,834 (gzip 10,675) | 39,047 (gzip 11,413) |

  The dashboard chunk is smaller because its chart code moved into shared
  chunks. `ChartCard` grew from 6,462 (gzip 2,815) to 22,725 (gzip 9,159)
  bytes: it now holds `useChartSize` and the d3 code that the pages share.
  Two chunks are new: `BarChart` (5,789; gzip 2,530) and `RangeGroup`
  (20,878; gzip 7,316). The entry chunk is 653,248 bytes (gzip 208,732), 112
  bytes more than the 653,136 bytes before. The sum of all `.js` files is
  3,224,681 bytes, 19,396 bytes more than the 3,205,285 bytes before.

## Charts

The chart components are in `components/charts/`: `BarChart` (vertical or
horizontal, stacked segments, negative values below the zero line),
`LineChart`, `AreaChart`, `ChartTooltip`, `ChartLegend`, `ChartCard`, `Axis`, `useChartSize` and
`useDismissOutside` (closes a tooltip on a tap outside the chart or on Escape). They
use d3-scale, d3-shape and d3-array for the math, and React for the SVG.

- Every chart goes in a `ChartCard`, also a chart with no table under it. The
  card has the "Hide chart" button and keeps the choice for each viewer in
  `localStorage`, under the key that the chart gives
  (`counterpoise.<name>Chart.hidden`). The page works when the storage is
  blocked. `title` is the heading (default "Chart"). Each chart gives its own
  title, for example "Allocation", "Gains by month" and "Report". `actions` is
  a node, such as the range group of `NetWorthCard`, that shows before the
  button while the chart is shown. On a narrow screen, the actions go to a
  second line under the title. If they are still too wide, the groups wrap
  onto more lines. Each group and the button keep their labels whole
  (`whitespace-nowrap` on each, not on the row), so a header of three
  controls does not make the page scroll sideways at 320 px. A hidden chart
  keeps only the header row, with `py-2` in place of `py-4` and no margin
  under the header, so that it takes little height above a register or a
  table. Put the data fetch in a child of the card: a hidden chart
  then sends no request. Each component that draws a chart has a DOM test
  that clicks "Hide chart", mounts the component again, and checks that the
  chart stays hidden and that "Show chart" brings it back
  (`tests/components/charts/ChartCard.test.tsx` and the test of each chart
  component). Give a new chart component the same test. A scan for a
  `<ChartCard` tag next to a chart tag cannot tell a chart inside the card
  from a chart beside it.
- `AreaChart` draws stacked areas over time, with d3-shape `stack` and
  `stackOffsetDiverging`: positive series stack up from zero, negative
  series stack down. All series have the same dates. The optional `total`
  series is a 2 px line on top. The tooltip shows each series and the total
  (the sum of the series when there is no `total`). `totalLabel` names the
  total row of the tooltip (default "Total"). `NetWorthCard` passes "Net
  worth", as the legend and the table say. `DateAxis` and `toDate()`
  in `Axis.tsx` are the date labels that `LineChart` and `AreaChart` share.
- `NetWorthCard` (`components/dashboard/`) has a "Total / By group" view
  group before the range group. "Total" is the net worth line. "By group"
  reads `net-worth-history?groupBy=account` and draws an `AreaChart` of the
  top-level asset and liability accounts, shaped by
  `toNetWorthGroupChart()`, with a `ChartLegend` and net worth as the total
  line. The view is component state only. It is not stored. The `sr-only`
  table of "By group" has one column for each shown group. It is in an
  `sr-only` div: a table does not get narrower than its columns, so a wide
  table with only `sr-only` makes the page scroll sideways on a phone.
- Put each `sr-only` chart table in an `sr-only` div (`<div className="sr-only">
  <table>...`). A table does not get narrower than its columns, so a wide
  table with only `sr-only` on the table makes the page scroll sideways on a
  phone. All chart tables follow this rule.
- `RangeGroup` (`components/charts/RangeGroup.tsx`) is the 1Y / 5Y / All
  button group for `actions`. `rangeStart()` in `lib/chart-range.ts` gives the
  first date of a range. `PriceHistoryChart` (`components/securities/`) is the
  price line on the security page. It reads `prices?limit=5000&startDate=...`,
  apart from the price table, and it fetches again when the page changes a
  price. A security with a fixed price has no price history, so the page
  shows no chart card for it. The price table is the visible table, so this
  chart has no `sr-only` table.
- `PayeeSpendingChart` (`components/payees/`) is the "By month" card on the
  payee page. It reads `reports/data?payeeId=...&accountTypes=income,expense`
  for the last 12 months (local dates, from the first day of the month 11
  months back). `toPayeeSpendingChart()` shapes the rows with `groupSplits()`
  and `toChartData()` with `["month"]`, as the report chart does, and adds a
  zero group for each empty month, so that a payee that is paid each quarter
  does not look monthly. `ReportBars` (exported from `ReportChart.tsx`) draws
  them, 160 / 200 high. The page gives a `refreshKey`, which it increases
  after a save or a delete of a transaction, and the chart fetches again. Each
  fetch takes one date snapshot for the request dates and for the months of
  the bars, and keeps them with the response, so a refresh after a month
  boundary moves the window. The
  transaction list shows no monthly totals, so the chart has an `sr-only`
  table of month, type and amount.
- `IncomeStatementCharts` (`components/reports/`) puts two cards on the
  income statement page, between the summary cards and the account cards.
  "Income and expense" reads `reports/data?accountTypes=income,expense`
  with the page period (no dates for "All time"). The page passes
  `activeAccountIds`, and the chart drops the splits of other accounts, because
  the route returns inactive accounts too and the page totals do not, so the
  monthly totals add up to the summary cards. It draws Income, Expense
  and Net as three bars for each month, because `BarChart` has no line
  overlay. Months without splits get zero bars. When the range has more than
  24 months (`MAX_MONTHS`, the rule of the realized gains chart), each group
  is one year, so that the bars stay wide enough on a phone. A range with fewer than 2
  months removes the card, and a hidden card sends no request, so the card
  stays with its "Show chart" button. It has an `sr-only` table. Its height
  (and the height of its loading placeholder) is 160 / 200, set with the `verticalHeight` prop of `ReportBars`. "Expense by
  category" uses the expense balances that the page already has, rolled up to
  the top-level account. Each balance is the own balance of one account (the
  `income-statement` route and `GET /accounts` do not add children to a
  parent), so the roll-up adds each row once. The account cards are its
  visible table.
- `AccountBalanceChart` (`components/transactions/`) is the "Balance" card in
  the register, between the positions section and the transaction list. The
  page shows it only when one account is selected and that account is not an
  investment account. The positions section shows an investment account, and
  a line of its cash only would mislead. It reads
  `accounts/[id]/balance-history?startDate=...&endDate=<local today>` and
  draws the points with `toAccountBalanceChart()`. A new account, a new range
  or a new `refreshKey` (the page gives `positionsVersion + reconcileVersion`:
  the first changes after each data load, and the second after a reconcile
  toggle, which can move the date of a floating transaction) fetches again. Its height is 120 / 160, lower than
  the other charts, because the register needs its vertical space. The
  register shows a running balance only at each transaction, so the chart
  has an `sr-only` table of date and balance.

- The data of a chart comes from a pure function in `lib/` (for example
  `lib/report-chart.ts`, `lib/realized-gains-chart.ts`,
  `lib/allocation-chart.ts`). The component only draws it. Test the function.
- A horizontal chart is `BAR_ROW_HEIGHT` (from `BarChart.tsx`) times its bars,
  plus 32, high. A ranked chart shows the 10 largest items and puts the rest
  into "Other".
- A bar segment can have a `detail`, such as a share of the total. The
  tooltip shows it next to the value. Keep the series label short, because the
  detail takes space from it.

- Colors come from `--chart-1` to `--chart-8` in `app/globals.css`, with a
  light and a dark value. `--chart-8` is for "Other". Do not put a
  hard-coded color in a chart: the SVG uses `var(--chart-n)`, so a theme
  change needs no re-render. `tests/lib/chart-palette.test.ts` checks a
  contrast of 3:1 or more against `--bg-primary`.
- Axis labels use `formatCurrencyCompact`. Tooltips use `formatCurrency`.
  `valueTicks()` in `components/charts/Axis.tsx` drops a tick that is not a
  whole number of cents. When two short labels are the same, it gives each
  label the decimals that the tick step needs (`compactDecimals()`), for
  example "$1.00005M" or "$0.5". A left value axis makes the left margin
  wider when the longest label needs more than the default
  (`tickLabelWidth()`). A bottom value axis shows every nth label, so that
  two labels do not overlap.
- A chart has `role="img"` and an `aria-label` with the range and the
  totals. The table under the chart is the accessible form of the data.
- Only the pages that draw a chart import d3, so it is not in the entry
  chunk. Do not import `components/charts/` from a shared module.
- A test of a chart calls `stubResizeObserver()` from
  `tests/helpers/resize-observer.ts`, because jsdom has no
  `ResizeObserver`.

## The Mobile/Desktop Breakpoint Is In Two Places

The layout switch is **`lg` (1024px)**, and it is declared twice: as Tailwind
`lg:` classes in `BookNavbar.tsx`, `transactions/page.tsx` and
`accounts/page.tsx`, and as `MOBILE_BREAKPOINT` in `/hooks/useIsMobile.ts`.
**The two must move together.** The CSS controls the navbar, sidebar, drawer and
FAB; the hook is what `TransactionList.tsx` reads to render the card list
instead of the register table. Change one alone and you get a half-switched
layout — the sidebar hides while the crushed table stays.

`useIsMobile()` reads the media query in its first render (the client has no
server render), so a phone never builds the desktop table first.

## Touch Screens

- **Hover is not available.** Tailwind applies `hover:` and `group-hover:` only
  where the device can hover, so a control that is hidden until hover never
  shows on a phone or a tablet. Add `[@media(hover:none)]:` classes that show
  it, as the row actions trigger (⋯) in `TransactionList.tsx` does. A tablet
  1024px or wider gets the desktop table and still has no hover.
- **The register filters work on a phone.** The header shows the Filters button
  (with a count of the active filters, `showChips={false}`), and the chips get
  a row of their own below it (`TransactionFilterChips`).
- **Pinch zoom stays on.** The viewport tag has no `maximum-scale`, which on
  Android stops pinch zoom. The 16px input rule in `app/globals.css` is what
  stops iOS Safari from zooming on focus.
- **Money fields keep the text keyboard.** They take arithmetic (`12+3*2`, see
  `evaluateExpression()`) and a sign, and the iPhone `decimal` keypad has
  neither. Only price fields have `inputMode="decimal"`.

It is `lg`, not `md`, because the desktop navbar needs ~1019px. At `md` (768px)
every portrait iPad rendered a navbar it could not fit, which pushed More,
Search, Report an issue and the user menu off-screen entirely, and scrolled the
whole document sideways. The book-name button is capped (`sm:max-w-[10rem]`) so
that width stays bounded no matter how long a book is named.

The cap alone is not sufficient. At 1024px, a long book name at the full 10rem
went 31px under the Dashboard link. The left group (brand and book menu) has
`min-w-0` and the right cluster has `shrink-0`, so when the row is too narrow
the book name truncates further and the links stay where they are.
`tests/e2e/book-navbar-layout.spec.ts` measures this at 1024px.

Two register tables are `table-fixed` with a `<colgroup>` mixing `rem` and `%`
widths. Fixed widths are satisfied first, so when they exceed the container the
percentage column collapses to **0px** and its text paints over its neighbour —
this is how the Activity column disappeared. Keep the fixed columns under 36rem. No test asserts this budget, so check the
register at 1024px after you change a column width.

## Live refresh subscriptions

Use `useBookChanges` from `components/BookChangesProvider.tsx` within the book
layout. Subscribers receive table invalidations or a reset, never row contents.
The provider owns the WebSocket; adding a subscriber does not open another
connection. It closes on book navigation, unmount, and successful navbar logout.

A reset comes on each focus or return to the tab, and each time a socket opens,
also the first: the socket's baseline is taken when the server admits it, so a
write between a page's first read and that moment reaches the page only through
this reset.

`useBookChangesLive()` tells whether the socket is open. A poll for data that
only the hint tables hold skips its turn while it is: on the Worker, each request
wakes the Durable Object, which starts again after a short idle time. The navbar's
pending-count poll does this, and still polls after a read that failed, since no
hint follows a failed read. The sync page keeps its poll, because the last
sync time and error are in `plaid_tokens`, which sends no hint.

For a load on each return to the tab, use `onTabReturn()` from
`lib/tab-return.ts`, not your own `focus` and `visibilitychange` listeners. One
return fires both events, and two listeners load the data twice.

The transaction data hook serializes refreshes and retains a pending refresh
when another event arrives during a request. Automatic refreshes preserve the
loaded register extent and do not scroll to the top. They include projected and
pending Plaid rows and defer while edit/mobile-create modals are open. Responses
from obsolete book/filter scopes are discarded. Explicit local refreshes may run
inside editors (for example, after creating an account) and retain the existing
scroll behavior. No unsaved form state is replaced by live updates.

Every book page that shows data reloads it on a hint. A change made elsewhere
(an MCP tool, another tab, a scheduled job) thus appears without a reload. A
page outside the book layout (account, login, register, OAuth consent) has no
socket.

For a new page whose data is one answer (one request, or some requests that
go on the screen together), use `useBookResource` from
`hooks/useBookResource.ts`. It gives `{ data, loading, error, reload,
setData }` and follows each rule below: give it a stable `load` function,
the `tables`, the two error texts and `paused`. Without `refreshError`, a
failed reload is quiet: use that for a part of a page (a chart, the options
of a form), where a toast for each failure is too much. The dashboard, the
payee list, the securities list, the recurring page and `NetWorthCard` use
it, and so do the account lists of the income statement and of the bank
connections page. A hook call does not show the loading state again for a new
`load`; to start again from the placeholder (a new range of a chart), give the
component a new `key`, as `NetWorthCard` does. A resource with "load more", a
"not found" state, a debounced or user-run query, or a reload that its caller
must see fail uses the two parts directly: `useLiveReload(tables, reload, {
paused })` from `components/BookChangesProvider.tsx`, and `useLatestRequest()`
from `hooks/useLatestRequest.ts`. The detail pages of a payee, a security and
a recurring rule, the search page, the report builder, the period totals of
the income statement and the token list of the bank connections page do
this. The rules:

- `tables` holds the tables that the page's routes read. Read the Rust route
  to find them: for example, a payee count reads `transactions`, and the
  realized gains read `investment_lot_allocations`, which sends no hint, but
  each change to it also changes `investment_lots`. A reset always reloads.
- `paused` is true while an editor that loaded data fills is open. The hint is
  kept, and the reload runs one time when the editor closes. Thus a reload never
  replaces a draft.
- `reload` keeps the data on the screen: no skeleton, no loading text, the same
  filters, query, dates, tab and scroll position. A list with "load more"
  reloads as many rows as it shows.
- Only the latest request publishes, because a hint can start a reload while
  another is in flight. The first answer, not the first request, decides
  between the full-page error and a toast or a quiet failure. A failed reload
  keeps the old data.
- On a detail page, a 404 from a reload shows the page's "not found" state.
- A chart that loads its own data takes a `revision` or `refreshKey` prop from
  the page (`IncomeStatementCharts`, `PayeeSpendingChart`), or subscribes
  itself (`NetWorthCard`).

A page whose data is in a table that sends no hint (`plaid_tokens`) still
reloads on each return to the tab, because each return sends a reset. Do not add
`onTabReturn()` to such a page as well: the page then loads two times.

Local write refreshes and automatic invalidations share a fixed 400 ms scheduling
window, covering the usual server/browser notification delay without resetting
the timer on every event. Initial loads and filter changes run immediately.
Explicit refreshes still run when the socket is disconnected and retain their ensureId
and scroll behavior. Hints received after a fetch starts always queue a trailing
fetch; a late self-echo can therefore cause a second fetch. With hint-only events,
ignoring that echo could also discard an unrelated external write.

Market values, payees, projected rows and pending Plaid rows degrade independently
to empty lists if their requests fail. Only account/transaction request failures
block the register. The initial-load error flag is consumed by an active scope's
completion, so Strict Mode's aborted setup cannot turn an initial error into a
background toast.
