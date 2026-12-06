-- 工作流横向泳道：按数组顺序划分阶段，节点通过 laneId 归属。
ALTER TABLE workflows ADD COLUMN lanes TEXT NOT NULL DEFAULT '[]';
