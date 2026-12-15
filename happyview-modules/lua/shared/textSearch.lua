-- Whether a trimmed search term can use a trigram index (record validator
-- migrations 003 and 006). Without a usable trigram, LIKE can scan the entire
-- GIN index. Be conservative: require three consecutive ASCII letters or digits.
local function text_search_indexed(search)
  return search:find("%w%w%w") ~= nil
end

-- Binds `search` once and returns a function that builds the case-insensitive
-- substring condition for one record: matches(alias, fields), where `fields`
-- maps the record's jsonb expression to its searched text expressions. A field
-- without text does not match. Indexed terms use an escaped, literal LIKE on
-- `alias.record::jsonb`, the expression the trigram indexes cover; other terms
-- parse the record once and use strpos. Both match the same records.
local function text_search_matcher(values, search)
  local indexed = text_search_indexed(search)
  -- Escape the escape character itself as well as both LIKE wildcards.
  values[#values + 1] = indexed and ("%" .. search:gsub("([!%%_])", "!%1") .. "%") or search
  local term = "lower($" .. #values .. ")"
  return function(alias, fields)
    local record = indexed and alias .. ".record::jsonb" or "parsed.doc"
    local matches = {}
    for _, field in ipairs(fields(record)) do
      matches[#matches + 1] = indexed and "lower(" .. field .. ") LIKE " .. term .. " ESCAPE '!'"
        or "strpos(lower(" .. field .. "), " .. term .. ") > 0"
    end
    local predicate = table.concat(matches, " OR ")
    if indexed then return "(" .. predicate .. ")" end
    -- HappyView stores JSON as text. OFFSET 0 prevents PostgreSQL from inlining
    -- the cast into every field expression, so the search parses each candidate once.
    return "EXISTS (SELECT 1 FROM (SELECT " .. alias ..
      ".record::jsonb AS doc OFFSET 0) AS parsed WHERE " .. predicate .. ")"
  end
end
