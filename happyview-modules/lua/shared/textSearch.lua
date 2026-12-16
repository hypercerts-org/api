-- Whether a trimmed search term can use a trigram index (record validator
-- migrations 003 and 006). Without a usable trigram, LIKE can scan the entire
-- GIN index. Be conservative: require three consecutive ASCII letters or digits.
local function text_search_indexed(search)
  return search:find("%w%w%w") ~= nil
end

-- The matchers below bind `search` once and return a function that builds the
-- case-insensitive substring condition for one record: matches(alias, fields),
-- where `fields` maps the record's jsonb expression to its searched text
-- expressions. A field without text does not match. Both match the same records.

-- An escaped, literal LIKE on `alias.record::jsonb`, the expression the trigram
-- indexes cover.
local function text_search_index_matcher(values, search)
  -- Escape the escape character itself as well as both LIKE wildcards.
  values[#values + 1] = "%" .. search:gsub("([!%%_])", "!%1") .. "%"
  local term = "lower($" .. #values .. ")"
  return function(alias, fields)
    local matches = {}
    for _, field in ipairs(fields(alias .. ".record::jsonb")) do
      matches[#matches + 1] = "lower(" .. field .. ") LIKE " .. term .. " ESCAPE '!'"
    end
    return "(" .. table.concat(matches, " OR ") .. ")"
  end
end

-- Parses the record once and uses strpos, for a record already in hand.
local function text_search_parsed_matcher(values, search)
  values[#values + 1] = search
  local term = "lower($" .. #values .. ")"
  return function(alias, fields)
    local matches = {}
    for _, field in ipairs(fields("parsed.doc")) do
      matches[#matches + 1] = "strpos(lower(" .. field .. "), " .. term .. ") > 0"
    end
    -- HappyView stores JSON as text. OFFSET 0 prevents PostgreSQL from inlining
    -- the cast into every field expression, so the search parses each candidate once.
    return "EXISTS (SELECT 1 FROM (SELECT " .. alias .. ".record::jsonb AS doc OFFSET 0) AS parsed WHERE " ..
      table.concat(matches, " OR ") .. ")"
  end
end

-- The index matcher for terms a trigram index can serve, otherwise the parsed one.
local function text_search_matcher(values, search)
  if text_search_indexed(search) then return text_search_index_matcher(values, search) end
  return text_search_parsed_matcher(values, search)
end
