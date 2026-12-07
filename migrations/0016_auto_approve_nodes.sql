-- 远程节点配对后直接上线，不再需要二次批准。
UPDATE nodes
SET approved = 1,
    approved_by = COALESCE(approved_by, user_id)
WHERE mode = 'runtime';
