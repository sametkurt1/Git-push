//go:build windows

package github

import (
	"bytes"
	"context"
	"fmt"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	winhttpAccessTypeDefaultProxy   = 0
	winhttpAccessTypeAutomaticProxy = 4
	winhttpFlagSecure               = 0x00800000
	winhttpAddReqFlagAdd            = 0x20000000
	winhttpAddReqFlagReplace        = 0x80000000
	winhttpQueryStatusCode          = 19
	winhttpQueryCustom              = 65535
	winhttpQueryFlagNumber          = 0x20000000
	winhttpOptionDecompression      = 118
	winhttpDecompressionFlagAll     = 0x00000003 // GZIP | DEFLATE
	errInsufficientBuffer           = syscall.Errno(122)
)

var (
	winhttpDLL              = syscall.NewLazyDLL("winhttp.dll")
	procWinHttpOpen         = winhttpDLL.NewProc("WinHttpOpen")
	procWinHttpConnect      = winhttpDLL.NewProc("WinHttpConnect")
	procWinHttpOpenRequest  = winhttpDLL.NewProc("WinHttpOpenRequest")
	procWinHttpSetOption    = winhttpDLL.NewProc("WinHttpSetOption")
	procWinHttpSetTimeouts  = winhttpDLL.NewProc("WinHttpSetTimeouts")
	procWinHttpAddHeaders   = winhttpDLL.NewProc("WinHttpAddRequestHeaders")
	procWinHttpSendRequest  = winhttpDLL.NewProc("WinHttpSendRequest")
	procWinHttpRecvResponse = winhttpDLL.NewProc("WinHttpReceiveResponse")
	procWinHttpQueryHeaders = winhttpDLL.NewProc("WinHttpQueryHeaders")
	procWinHttpQueryAvail   = winhttpDLL.NewProc("WinHttpQueryDataAvailable")
	procWinHttpReadData     = winhttpDLL.NewProc("WinHttpReadData")
	procWinHttpCloseHandle  = winhttpDLL.NewProc("WinHttpCloseHandle")
)

type platformTransport struct {
	sessionMu sync.Mutex
	hSession  uintptr
}

func newPlatformTransport() platformTransport {
	return platformTransport{}
}

func (t *platformTransport) close() {
	t.sessionMu.Lock()
	defer t.sessionMu.Unlock()
	if t.hSession != 0 {
		_, _, _ = procWinHttpCloseHandle.Call(t.hSession)
		t.hSession = 0
	}
}

func (t *platformTransport) getSession() (uintptr, error) {
	t.sessionMu.Lock()
	defer t.sessionMu.Unlock()
	if t.hSession != 0 {
		return t.hSession, nil
	}

	agent, err := syscall.UTF16PtrFromString("GitHub-Push-Manager-Go")
	if err != nil {
		return 0, err
	}

	h, _, callErr := procWinHttpOpen.Call(
		uintptr(unsafe.Pointer(agent)),
		winhttpAccessTypeAutomaticProxy,
		0, 0, 0,
	)
	if h == 0 {
		h, _, callErr = procWinHttpOpen.Call(
			uintptr(unsafe.Pointer(agent)),
			winhttpAccessTypeDefaultProxy,
			0, 0, 0,
		)
	}
	if h == 0 {
		return 0, fmt.Errorf("WinHTTP oturumu başlatılamadı: %w", callErr)
	}

	decomp := uint32(winhttpDecompressionFlagAll)
	_, _, _ = procWinHttpSetOption.Call(
		h,
		winhttpOptionDecompression,
		uintptr(unsafe.Pointer(&decomp)),
		uintptr(unsafe.Sizeof(decomp)),
	)

	t.hSession = h
	return h, nil
}

func (t *platformTransport) do(ctx context.Context, method, fullURL, token string, body []byte) (*apiResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	hSession, err := t.getSession()
	if err != nil {
		return nil, err
	}

	u, err := url.Parse(fullURL)
	if err != nil {
		return nil, fmt.Errorf("GitHub API URL geçersiz: %w", err)
	}

	isHTTPS := strings.EqualFold(u.Scheme, "https")
	port := 80
	if isHTTPS {
		port = 443
	}
	if p := u.Port(); p != "" {
		if parsed, pErr := strconv.Atoi(p); pErr == nil && parsed > 0 {
			port = parsed
		}
	}

	hostPtr, err := syscall.UTF16PtrFromString(u.Hostname())
	if err != nil {
		return nil, err
	}
	hConnect, _, callErr := procWinHttpConnect.Call(hSession, uintptr(unsafe.Pointer(hostPtr)), uintptr(port), 0)
	if hConnect == 0 {
		return nil, fmt.Errorf("GitHub sunucusuna bağlanılamadı: %w", callErr)
	}
	defer procWinHttpCloseHandle.Call(hConnect)

	verbPtr, err := syscall.UTF16PtrFromString(method)
	if err != nil {
		return nil, err
	}
	objPtr, err := syscall.UTF16PtrFromString(u.RequestURI())
	if err != nil {
		return nil, err
	}

	flags := uintptr(0)
	if isHTTPS {
		flags = winhttpFlagSecure
	}
	hRequest, _, callErr := procWinHttpOpenRequest.Call(
		hConnect,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(objPtr)),
		0, 0, 0, flags,
	)
	if hRequest == 0 {
		return nil, fmt.Errorf("GitHub API isteği oluşturulamadı: %w", callErr)
	}
	defer procWinHttpCloseHandle.Call(hRequest)

	timeoutMs := int32(DefaultTimeout / time.Millisecond)
	if deadline, ok := ctx.Deadline(); ok {
		rem := time.Until(deadline)
		if rem <= 0 {
			return nil, context.DeadlineExceeded
		}
		timeoutMs = int32(rem / time.Millisecond)
		if timeoutMs < 1000 {
			timeoutMs = 1000
		}
	}
	connectMs := timeoutMs
	if connectMs > 15000 {
		connectMs = 15000
	}
	_, _, _ = procWinHttpSetTimeouts.Call(
		hRequest,
		uintptr(connectMs),
		uintptr(connectMs),
		uintptr(timeoutMs),
		uintptr(timeoutMs),
	)

	var hdr strings.Builder
	hdr.WriteString("Accept: application/vnd.github+json\r\n")
	hdr.WriteString("X-GitHub-Api-Version: " + APIVersion + "\r\n")
	if tok := strings.TrimSpace(token); tok != "" {
		hdr.WriteString("Authorization: Bearer " + tok + "\r\n")
	}
	if len(body) > 0 {
		hdr.WriteString("Content-Type: application/json\r\n")
	}

	hdrPtr, err := syscall.UTF16PtrFromString(hdr.String())
	if err != nil {
		return nil, err
	}
	_, _, _ = procWinHttpAddHeaders.Call(
		hRequest,
		uintptr(unsafe.Pointer(hdrPtr)),
		^uintptr(0),
		winhttpAddReqFlagAdd|winhttpAddReqFlagReplace,
	)

	var bodyPtr uintptr
	bodyLen := uintptr(len(body))
	if len(body) > 0 {
		bodyPtr = uintptr(unsafe.Pointer(&body[0]))
	}
	ok, _, sendErr := procWinHttpSendRequest.Call(hRequest, 0, 0, bodyPtr, bodyLen, bodyLen, 0)
	runtime.KeepAlive(body)
	if ok == 0 {
		return nil, fmt.Errorf("GitHub API'ye ulaşılamadı: %w", sendErr)
	}

	ok, _, recvErr := procWinHttpRecvResponse.Call(hRequest, 0)
	if ok == 0 {
		return nil, fmt.Errorf("GitHub API yanıtı alınamadı: %w", recvErr)
	}

	var statusCode uint32
	statusSize := uint32(unsafe.Sizeof(statusCode))
	ok, _, qErr := procWinHttpQueryHeaders.Call(
		hRequest,
		winhttpQueryStatusCode|winhttpQueryFlagNumber,
		0,
		uintptr(unsafe.Pointer(&statusCode)),
		uintptr(unsafe.Pointer(&statusSize)),
		0,
	)
	if ok == 0 {
		return nil, fmt.Errorf("HTTP durum kodu okunamadı: %w", qErr)
	}

	var respBuf bytes.Buffer
	chunk := make([]byte, 16*1024)
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var avail uint32
		ok, _, availErr := procWinHttpQueryAvail.Call(hRequest, uintptr(unsafe.Pointer(&avail)))
		if ok == 0 {
			return nil, fmt.Errorf("yanıt akışı okunamadı: %w", availErr)
		}
		if avail == 0 {
			break
		}

		toRead := int(avail)
		if toRead > len(chunk) {
			toRead = len(chunk)
		}
		var readN uint32
		ok, _, readErr := procWinHttpReadData.Call(
			hRequest,
			uintptr(unsafe.Pointer(&chunk[0])),
			uintptr(toRead),
			uintptr(unsafe.Pointer(&readN)),
		)
		if ok == 0 {
			return nil, fmt.Errorf("yanıt gövdesi okunamadı: %w", readErr)
		}
		if readN == 0 {
			break
		}
		if respBuf.Len()+int(readN) > maxResponseBytes {
			return nil, fmt.Errorf("GitHub API yanıtı güvenlik sınırını aştı")
		}
		respBuf.Write(chunk[:readN])
	}

	return &apiResponse{
		StatusCode:         int(statusCode),
		Body:               respBuf.Bytes(),
		RateLimitRemaining: queryCustomHeader(hRequest, "x-ratelimit-remaining"),
		Link:               queryCustomHeader(hRequest, "Link"),
	}, nil
}

func queryCustomHeader(hRequest uintptr, name string) string {
	namePtr, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return ""
	}
	buf := make([]uint16, 256)
	byteLen := uint32(len(buf) * 2)
	ok, _, callErr := procWinHttpQueryHeaders.Call(
		hRequest,
		winhttpQueryCustom,
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(unsafe.Pointer(&byteLen)),
		0,
	)
	if ok == 0 && callErr == errInsufficientBuffer && byteLen > 0 {
		buf = make([]uint16, byteLen/2+1)
		ok, _, _ = procWinHttpQueryHeaders.Call(
			hRequest,
			winhttpQueryCustom,
			uintptr(unsafe.Pointer(namePtr)),
			uintptr(unsafe.Pointer(&buf[0])),
			uintptr(unsafe.Pointer(&byteLen)),
			0,
		)
	}
	if ok == 0 || byteLen == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:byteLen/2])
}
