# 修复 require_role 参数传参错误
import re

filepath = 'backend/app/api/v1/website.py'
with open(filepath, 'r', encoding='utf-8') as f:
    content = f.read()

# 替换 require_role(["admin", "editor"]) 为 require_role("admin", "editor")
content = content.replace('require_role(["admin", "editor"])', 'require_role("admin", "editor")')

with open(filepath, 'w', encoding='utf-8') as f:
    f.write(content)

print('修复完成')
