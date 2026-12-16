function handle()
  local workscope_tags, cursor, total_count = workscope_tag_list()
  local response = { workscopeTags = toarray(workscope_tags), totalCount = total_count }
  if cursor then response.cursor = cursor end
  return response
end
