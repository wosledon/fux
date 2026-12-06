-- 旧版工作区在默认任务类型升级前已创建：模板引用了变量，但 variables_schema 仍为 []。
-- 只回填标题、内容与旧版内置模板完全一致的类型，避免覆盖用户自定义模板。
UPDATE task_types
SET variables_schema = '[{"name":"title","label":"标题","required":true},{"name":"problem","label":"现象","required":true},{"name":"expected","label":"期望","required":true}]'
WHERE variables_schema = '[]'
  AND name = 'Bug 修复'
  AND title_template = '修复: {{title}}'
  AND content_template = '## 现象
{{problem}}

## 期望
{{expected}}

请定位根因并修复，补充必要的测试。';

UPDATE task_types
SET variables_schema = '[{"name":"title","label":"标题","required":true},{"name":"requirement","label":"需求","required":true},{"name":"acceptance","label":"验收标准","required":true}]'
WHERE variables_schema = '[]'
  AND name = '功能开发'
  AND title_template = ' feat: {{title}}'
  AND content_template = '## 需求
{{requirement}}

## 验收标准
{{acceptance}}';

UPDATE task_types
SET variables_schema = '[{"name":"title","label":"标题","required":true},{"name":"target","label":"评审目标","required":true}]'
WHERE variables_schema = '[]'
  AND name = '代码评审'
  AND title_template = '评审: {{title}}'
  AND content_template = '请评审 {{target}} 的实现，关注正确性、安全性与可维护性，输出评审意见。';

UPDATE task_types
SET variables_schema = '[{"name":"title","label":"标题","required":true},{"name":"target","label":"文档对象","required":true},{"name":"outline","label":"大纲","required":true}]'
WHERE variables_schema = '[]'
  AND name = '文档撰写'
  AND title_template = '文档: {{title}}'
  AND content_template = '请为 {{target}} 撰写文档，包含 {{outline}}。';

UPDATE task_types
SET variables_schema = '[{"name":"title","label":"标题","required":true},{"name":"background","label":"背景","required":true},{"name":"question","label":"问题","required":true}]'
WHERE variables_schema = '[]'
  AND name = '调研'
  AND title_template = '调研: {{title}}'
  AND content_template = '## 背景
{{background}}

## 问题
{{question}}

请输出结论与建议。';
