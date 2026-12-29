APP     := Insight.app
BUILT   := src-tauri/target/release/bundle/macos/$(APP)
TARGET  := /Applications/$(APP)
RUNNING := $(APP)/Contents/MacOS/insight

.PHONY: help dev install status down test

help:
	@echo "make install  构建并安装到“应用程序”（macOS），更新也用它"
	@echo "make dev      热重载开发"
	@echo "make status   查看运行状态"
	@echo "make down     退出 Insight 和开发进程"
	@echo "make test     类型检查与单元测试"

node_modules: package.json pnpm-lock.yaml
	pnpm install --frozen-lockfile
	@touch node_modules

dev: node_modules
	env -u CI pnpm tauri dev

# 构建成功后才替换旧版本；本机数据在用户目录里，不受影响
install: node_modules
	env -u CI pnpm tauri build
	codesign --force --sign - -r='designated => identifier "io.github.kris4js.insight"' "$(BUILT)"
	@if pkill -f '$(RUNNING)'; then sleep 1; fi
	@if [ -d "$(TARGET)" ]; then rm -r "$(TARGET)"; fi
	ditto "$(BUILT)" "$(TARGET)"
	@echo "已安装到 $(TARGET)"

status:
	@pgrep -fl '$(RUNNING)' || echo "Insight 未运行"
	@lsof -nP -iTCP:1420 -sTCP:LISTEN || echo "开发服务未运行"

down:
	-@pkill -f '$(RUNNING)'
	-@pkill -f 'target/debug/insight'
	-@lsof -tiTCP:1420 -sTCP:LISTEN | xargs kill 2>/dev/null

test: node_modules
	pnpm exec tsc --noEmit
	cd src-tauri && cargo test
