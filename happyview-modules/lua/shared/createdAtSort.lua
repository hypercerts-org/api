-- Sort key for a happyview_records row: the record's own createdAt when it is a
-- valid zoned timestamp, otherwise the row's indexed_at, then its created_at.
-- The rule lives in the SQL function hc_record_sort_at (record validator
-- migration 012). On a stored row (record is text) this expression is exactly
-- the one the hc_record_sort index (migration 013) is built on, so a page that
-- orders by it on the stored row reads the index instead of sorting the
-- collection. On a parsed row (record is jsonb) the cast is a no-op and the
-- value is the same. `alias` is the table alias; nil selects unqualified columns.
local function created_at_sort(alias)
  local prefix = alias and (alias .. ".") or ""
  return "hc_record_sort_at(" .. prefix .. "record::jsonb->>'createdAt', " .. prefix .. "indexed_at, " ..
    prefix .. "created_at)"
end
