.PHONY: all build build-all test clean windows windows-arm64 linux linux-arm64 install-linux uninstall-linux

BINARY_NAME=gpm
BUILD_DIR=bin
LDFLAGS=-s -w -buildid=

all: test build

build: windows linux

build-all: windows windows-arm64 linux linux-arm64

windows:
	@echo "Building Windows amd64 portable binary..."
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BUILD_DIR)/$(BINARY_NAME).exe ./cmd/gpm

windows-arm64:
	@echo "Building Windows arm64 portable binary..."
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 GOOS=windows GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BUILD_DIR)/$(BINARY_NAME)-windows-arm64.exe ./cmd/gpm

linux:
	@echo "Building Linux amd64 portable binary..."
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BUILD_DIR)/$(BINARY_NAME)-linux ./cmd/gpm
	@chmod +x $(BUILD_DIR)/$(BINARY_NAME)-linux GitHub-Push-Manager.desktop scripts/launch-linux.sh scripts/install-linux.sh scripts/uninstall-linux.sh

linux-arm64:
	@echo "Building Linux arm64 portable binary..."
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BUILD_DIR)/$(BINARY_NAME)-linux-arm64 ./cmd/gpm
	@chmod +x $(BUILD_DIR)/$(BINARY_NAME)-linux-arm64

install-linux: linux
	@./scripts/install-linux.sh

uninstall-linux:
	@./scripts/uninstall-linux.sh

test:
	@echo "Running Go unit tests..."
	go test -v ./...

clean:
	@rm -rf $(BUILD_DIR)
