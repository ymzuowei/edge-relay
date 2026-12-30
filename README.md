# EdgeRelay

基于 [vfarid/v2ray-worker](https://github.com/vfarid/v2ray-worker/tree/092bcf48430fc9ed108a8e7032213cfd63964834) 的限定目标 TCP 转发实验。上游作者 Vahid Farid，Copyright 2024，保留 [GPLv3](LICENSE) 和 Git 历史。2026-12-30 修改了 Worker 入口、VLESS 转发、构建和测试。原面板、订阅、Trojan 和第三方列表未接入构建，旧工作流已移出运行目录。仅使用本页说明。

**当前仅限本地验证。** [Cloudflare 自助服务协议 §2.2.1(j)](https://www.cloudflare.com/terms/) 限制使用其服务提供 VPN 或类似代理，除非获得明确书面许可。不要假定私用或目标白名单自动豁免。真实使用前须核实适用协议、取得所需许可并单独确认部署。

## 复现

使用 Node.js 22.23.2、npm 和锁文件。依赖和临时文件建议放在数据盘。下列命令只构建和测试，不发布。

```sh
npm ci
npm run build
npm test
```

可选集成测试需要 sing-box 1.14.12。将当前进程环境变量 SING_BOX 设为该程序的绝对路径，执行 `npm run test:loopback`。测试从仓库根目录运行，在回环地址使用临时端口、随机 UUID 和 Miniflare 自签证书，仅测试进程跳过该本地证书校验。两份 sing-box 实例分别模拟 SOCKS5 入口和已有上游，结束时关闭。无需真实节点、云账户或 VPS。

## 配置与使用

1. 将 [客户端模板](examples/sing-box.json) 复制到被忽略的 `.local/`。替换本地用户、口令、监听地址与端口，上游 SOCKS5 地址、端口与认证，以及 Worker 主机、TLS 名称、端口和 UUID。无认证的上游删除对应两个认证字段。保留证书校验。独立入口与现有上游必须使用不同端口，上游到 Worker 的连接不能回到此入口。
2. 在私有配置中生成随机 UUID v4，与平台 Secret `RELAY_UUID` 一致。另一个 Secret `TARGETS` 采用逗号分隔的精确主机与端口对，示例见 [变量模板](examples/bindings.example)。缺失或格式错误时入口返回 503。实际值、日志和订阅均留在仓库外或 .local 下。
3. 同步修改客户端路由和目标清单。登录、跳转和世界服务器分别列出。应用传域名时按域名匹配，传 IPv4 时按地址匹配，禁止其他目标。仅支持 WSS /vless-ws、VLESS v0、TCP、IPv4 和域名。关闭 early data、MUX、UDP 和 flow。
4. 仅在许可和部署确认齐备后，以私有 Wrangler 配置指定服务名与域名，使用平台 Secrets 配置上述两项，核对 dry-run 后再使用 Wrangler 发布。先用 sing-box check -c 校验私有配置，再将应用 SOCKS5 指向入口。局域网共享需单独确认，限可信内网接口、限定来源的防火墙和独立口令。SOCKS5 认证本身不加密，禁止暴露到公网。

## 边界与诊断

TCP 建立后立即回复协议头，允许服务端先发。单写入器按序等待写入。握手与建连共限 10 秒，待写上限 1 MiB 或 256 帧。下行在运行时提供 bufferedAmount 时检测积压，WebSocket 发送不提供可等待的背压。任一端关闭即结束会话，不支持半关闭和自动重放。无应用层日志。

HTTP 404 检查 TLS、路径、升级头或 early data。WS 1008 检查凭据、目标、协议和超时，1011 检查 TCP 建连与读写，1013 检查慢端或突发积压。仅记录阶段、关闭码和耗时。详见 [验收记录](PROGRESS.md)。
