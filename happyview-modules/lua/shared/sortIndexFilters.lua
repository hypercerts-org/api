-- Filters with which a page may walk the sort index and stop after limit + 1
-- rows: the collection and an rkey. Any other filter keeps the parsed path,
-- where the filter's own index narrows the rows before they are sorted:
-- - a list of record URIs is at most a page of rows, which the primary key
--   finds directly; a page that walked the sort index testing them could read
--   the whole collection to find them;
-- - a JSON field, an EXISTS or a text search has a guessed selectivity, and a
--   page that walked the sort index testing it could read the whole
--   collection to find a rare match;
-- - an author DID can match most of a collection, and a generic plan, which
--   does not see the value, reads that author's rows by the author index and
--   sorts them, computing the indexed sort key for each one; the parsed path
--   does the same sort more cheaply.
-- The 20 collections covered by the partial index hc_record_sort
-- (record validator migration 013). Keep this set identical to that index's
-- WHERE collection IN (...) predicate so a new chronological list on an
-- unindexed collection stays on the parsed path until an index covers it.
local SORT_INDEX_COLLECTIONS = {
  ["app.certified.actor.organization"] = true,
  ["app.certified.actor.profile"] = true,
  ["app.certified.badge.award"] = true,
  ["app.certified.badge.definition"] = true,
  ["app.certified.badge.response"] = true,
  ["app.certified.link.evm"] = true,
  ["app.certified.location"] = true,
  ["org.hypercerts.claim.activity"] = true,
  ["org.hypercerts.claim.contribution"] = true,
  ["org.hypercerts.claim.contributorInformation"] = true,
  ["org.hypercerts.claim.rights"] = true,
  ["org.hypercerts.collection"] = true,
  ["org.hypercerts.context.acknowledgement"] = true,
  ["org.hypercerts.context.attachment"] = true,
  ["org.hypercerts.context.evaluation"] = true,
  ["org.hypercerts.context.measurement"] = true,
  ["org.hypercerts.entity.feature"] = true,
  ["org.hypercerts.funding.receipt"] = true,
  ["org.hypercerts.vocab.tag"] = true,
  ["org.hypercerts.workscope.tag"] = true,
}

local SORT_INDEX_FILTERS = {
  "^rkey = '[^']*'$",
  "^FALSE$",
}

-- condition without its table alias ("award.did IN ($1)" -> "did IN ($1)").
-- Returns (allowed, is_indexed_collection).
local function sort_index_filter(condition)
  local column_condition = condition:gsub("^[%w_]+%.", "", 1)
  local collection = column_condition:match("^collection = '([^']*)'$")
  if collection ~= nil then return SORT_INDEX_COLLECTIONS[collection] == true, true end
  for _, pattern in ipairs(SORT_INDEX_FILTERS) do
    if column_condition:match(pattern) then return true, false end
  end
  return false, false
end

local function sort_index_filters(where)
  local has_collection = false
  for _, condition in ipairs(where) do
    local allowed, is_collection = sort_index_filter(condition)
    if not allowed then return false end
    if is_collection then has_collection = true end
  end
  return has_collection
end

-- LIMIT for a page that walks the sort index: limit + 1 (one row of lookahead)
-- written into the SQL rather than bound. A generic plan cannot see a bound
-- LIMIT and assumes a tenth of the rows, which can make a sort of the whole
-- collection look cheaper than the index. limit is a validated integer, 1 to 100.
local function sort_index_limit(limit)
  return "LIMIT " .. string.format("%d", limit + 1)
end

-- The sort key read from the stored row (record is text), as the SQL function
-- hc_record_sort_at (record validator migration 012). This is exactly the
-- expression the hc_record_sort index (migration 013) is built on, so a page
-- that orders the stored rows by it reads the index instead of sorting the
-- collection. It returns the same value as created_at_sort, which is cheaper
-- per row where the index cannot serve the order. `alias` is the table alias;
-- nil selects unqualified columns.
local function record_sort_key(alias)
  local prefix = alias and (alias .. ".") or ""
  return "hc_record_sort_at(" .. prefix .. "record, " .. prefix .. "indexed_at, " .. prefix .. "created_at)"
end

-- The tie-breaker as the index stores it: the URI as an expression, so pages
-- order and continue by the index while lookups by URI (uri = ..., uri IN ...)
-- do not match it and keep the primary key. Same text, same order as uri.
local function record_sort_uri(alias)
  return "(" .. (alias and (alias .. ".") or "") .. "uri || '')"
end
