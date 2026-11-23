.PHONY: all build test clean windows linux

BINARY_NAME=gpm
BUILD_DIR=bin

all: test build

build: windows linux

windows:
	@echo "Building Windows portable binary..."
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -ldflags="-s -w" -o $(BUILD_DIR)/$(BINARY_NAME).exe ./cmd/gpm

linux:
	@echo "Building Linux portable binary..."
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o $(BUILD_DIR)/$(BINARY_NAME)-linux ./cmd/gpm

test:
	@echo "Running Go unit tests..."
	go test -v -race ./...

clean:
	@rm -f $(BUILD_DIR)/$(BINARY_NAME).exe $(BUILD_DIR)/$(BINARY_NAME)-linux
