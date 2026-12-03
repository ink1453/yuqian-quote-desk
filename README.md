# 煜谦报价台

用于生鲜成本核算和每周报价的内部 Web 工具。

- 手工报价通过浏览器计算成品完全成本和毛利率，可生成报价卡。输入保存在当前浏览器，打开后可离线使用。
- 线上报价按周和区域维护 SKU 清单，支持 Excel 导入、成本核算、报价确认和导出。页面和 API 由同一个火山引擎 Supabase Edge Function 提供，业务记录存放在 PostgreSQL。

## 本机验证

使用 Node.js 24，在项目根目录运行。

~~~sh
npm ci
npm test
npm run smoke
~~~

测试通过 PGlite 在本机运行。构建会打包网页、手工报价、空白 Excel 模板和 Edge Function。打包后的页面脚本以内容哈希区分版本。

## 配置与部署

本仓库使用演示成本和费率。接入业务前按实际口径配置手工报价初始值和线上导入默认值，位置见 quick/app.js、quick/index.html 和 worker/handler.mjs。已保存的商品成本以数据库记录为准。

准备火山 Supabase 工作区，以及本机已登录的火山 CLI profile。在当前终端设置下列变量，凭据由本机 CLI 读取。

~~~sh
export QUOTE_WORKSPACE_ID='your-workspace-id'
export QUOTE_VOLC_PROFILE='your-cli-profile'
export QUOTE_PUBLIC_URL='https://your-project.example.invalid/functions/v1/desk/'
~~~

新库首次初始化服务端表和数据库函数，再部署 desk 函数。

~~~sh
node scripts/install-schema.mjs
node scripts/deploy.mjs
node scripts/owner.mjs
~~~

管理员脚本在本机 .private 目录写入 30 分钟内可领取的首次邀请。登录后可发出录入员和报价员邀请，每条邀请只可领取一次。已登录设备长期有效，管理员可撤销设备。主动退出也会使当前会话失效。浏览器清除凭据或更换设备后需要新邀请。

已有 SQLite 版报价台可用 scripts/import-first.mjs 传入单周数据文件进行迁移。脚本在事务内校对数据。已有 Supabase 版如果仍使用旧版设备授权时限，运行 scripts/install-schema.mjs --permanent-access 迁移仍有效的设备。常规代码更新运行 scripts/deploy.mjs，会先按目标入口重新构建，再部署。

配置好目标工作区后，可运行 QUOTE_TEST_CLOUD=1 npm test 使用云端隔离模式跑回归。通过 node scripts/verify-live.mjs YYYY-MM-DD 条数 验证指定周一的线上清单和登录流程。
