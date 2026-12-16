UPDATE "CampaignTableView"
SET "clientHidden" = array_append("clientHidden", 'builtin:phone')
WHERE NOT ('builtin:phone' = ANY("clientHidden"));
