-- Where a report came from: 'app' for a person in the app, 'mcp' for an MCP
-- tool (an assistant). The issue-sync job labels an MCP report
-- from-assistant, and the issue-fix workflow does not start on such an
-- issue, or merge its fix, without the owner. Text that reaches an
-- assistant (a bank memo, an email in the same chat) can tell it to file a
-- report, and the fix workflow runs an agent on the report text
-- (guides/issue-sync.md). The reports that exist now were all made before
-- the column, so they are 'app'.
ALTER TABLE issue_reports ADD COLUMN origin TEXT NOT NULL DEFAULT 'app'
    CHECK (origin IN ('app', 'mcp'));
