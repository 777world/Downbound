#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <sddl.h>
#include <shellapi.h>
#include <array>
#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#include "payload_config.h"

namespace fs = std::filesystem;
using Bytes = std::array<unsigned char, 32>;
struct Failure final : std::runtime_error { using std::runtime_error::runtime_error; };
[[noreturn]] void fail(const char* message) { throw Failure(message); }
[[noreturn]] void winfail(const char* message) {
    throw Failure(std::string(message) + " (Windows error " + std::to_string(GetLastError()) + ")");
}
struct Handle final {
    HANDLE value = INVALID_HANDLE_VALUE;
    explicit Handle(HANDLE h) : value(h) {}
    ~Handle() { if (value != INVALID_HANDLE_VALUE && value != nullptr) CloseHandle(value); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    Handle(Handle&& other) noexcept : value(other.value) { other.value = INVALID_HANDLE_VALUE; }
};
struct LocalFreeDeleter { void operator()(void* p) const noexcept { if (p != nullptr) LocalFree(p); } };
using LocalMemory = std::unique_ptr<void, LocalFreeDeleter>;
struct Blob { const unsigned char* data; DWORD size; };

Blob resource(WORD id) {
    HRSRC entry = FindResourceW(nullptr, MAKEINTRESOURCEW(id), RT_RCDATA);
    if (entry == nullptr) winfail("An installer component is missing");
    HGLOBAL loaded = LoadResource(nullptr, entry);
    DWORD size = SizeofResource(nullptr, entry);
    const auto* data = static_cast<const unsigned char*>(loaded == nullptr ? nullptr : LockResource(loaded));
    if (data == nullptr || size == 0) fail("An installer component is empty");
    return { data, size };
}
Bytes hash_bytes(const unsigned char* data, DWORD size) {
    BCRYPT_ALG_HANDLE provider = nullptr;
    if (BCryptOpenAlgorithmProvider(&provider, BCRYPT_SHA256_ALGORITHM, nullptr, 0) < 0)
        fail("SHA-256 provider is unavailable");
    Bytes result{};
    NTSTATUS status = BCryptHash(provider, nullptr, 0,
        const_cast<PUCHAR>(data), size, result.data(), static_cast<ULONG>(result.size()));
    BCryptCloseAlgorithmProvider(provider, 0);
    if (status < 0) fail("SHA-256 verification failed");
    return result;
}
void require_blob(Blob blob, std::uint64_t size, const Bytes& expected) {
    if (blob.size != size || hash_bytes(blob.data, blob.size) != expected)
        fail("Installer component integrity verification failed");
}
Handle open_checked(const fs::path& path, DWORD access, DWORD share, DWORD creation) {
    HANDLE h = CreateFileW(path.c_str(), access, share, nullptr, creation,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) winfail("Could not open an installer staging file");
    Handle result(h);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(h, &info)) winfail("Could not inspect a staging file");
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0)
        fail("Unexpected staging file type");
    return result;
}
void write_all(HANDLE file, const unsigned char* bytes, DWORD length) {
    DWORD offset = 0;
    while (offset < length) {
        DWORD count = std::min<DWORD>(length - offset, 1024U * 1024U);
        DWORD written = 0;
        if (!WriteFile(file, bytes + offset, count, &written, nullptr)) winfail("Writing installer data failed");
        if (written != count) fail("Incomplete installer data write");
        offset += written;
    }
}
void write_blob(const fs::path& path, Blob blob) {
    Handle file = open_checked(path, GENERIC_WRITE, 0, CREATE_NEW);
    write_all(file.value, blob.data, blob.size);
    if (!FlushFileBuffers(file.value)) winfail("Flushing installer data failed");
}
void require_file(HANDLE file, std::uint64_t expected_size, const Bytes& expected_hash) {
    LARGE_INTEGER size{};
    if (!GetFileSizeEx(file, &size)) winfail("Could not measure a staged component");
    if (size.QuadPart <= 0 || static_cast<std::uint64_t>(size.QuadPart) != expected_size ||
        expected_size > MAXDWORD) fail("Staged component has an unexpected size");
    Handle mapping(CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr));
    if (mapping.value == nullptr) winfail("Could not map a staged component");
    const auto* data = static_cast<const unsigned char*>(MapViewOfFile(mapping.value, FILE_MAP_READ, 0, 0, 0));
    if (data == nullptr) winfail("Could not read a staged component");
    Bytes actual{};
    try { actual = hash_bytes(data, static_cast<DWORD>(expected_size)); }
    catch (...) { UnmapViewOfFile(data); throw; }
    if (!UnmapViewOfFile(data)) winfail("Could not release a staged component");
    if (actual != expected_hash) fail("Staged component SHA-256 does not match");
}
std::wstring random_name() {
    std::array<unsigned char, 16> random{};
    if (BCryptGenRandom(nullptr, random.data(), static_cast<ULONG>(random.size()),
        BCRYPT_USE_SYSTEM_PREFERRED_RNG) < 0) fail("Could not create a secure temporary name");
    const wchar_t* hex = L"0123456789abcdef";
    std::wstring name = L"Downbound-Setup-";
    for (unsigned char byte : random) { name += hex[byte >> 4U]; name += hex[byte & 15U]; }
    return name;
}
fs::path make_private_directory() {
    std::vector<wchar_t> temp(32768);
    DWORD n = GetTempPathW(static_cast<DWORD>(temp.size()), temp.data());
    if (n == 0 || n >= static_cast<DWORD>(temp.size())) winfail("Could not locate the temporary directory");
    fs::path base(std::wstring(temp.data(), n));
    DWORD attributes = GetFileAttributesW(base.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) fail("Temporary directory is not suitable");
    ULARGE_INTEGER available{};
    if (!GetDiskFreeSpaceExW(base.c_str(), &available, nullptr, nullptr)) winfail("Could not check temporary disk space");
    if (available.QuadPart < kShellSize + kArchiveSize + kDecoderSize + 64ULL * 1024ULL * 1024ULL)
        fail("There is not enough temporary disk space to prepare Downbound");

    HANDLE raw_token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw_token)) winfail("Could not identify the current user");
    Handle token(raw_token);
    DWORD required = 0;
    if (GetTokenInformation(token.value, TokenUser, nullptr, 0, &required) ||
        GetLastError() != ERROR_INSUFFICIENT_BUFFER || required == 0)
        fail("Could not determine the user security identifier");
    std::vector<unsigned char> user(required);
    if (!GetTokenInformation(token.value, TokenUser, user.data(), required, &required))
        winfail("Could not read the user security identifier");
    auto* token_user = reinterpret_cast<TOKEN_USER*>(user.data());
    LPWSTR raw_sid = nullptr;
    if (!ConvertSidToStringSidW(token_user->User.Sid, &raw_sid)) winfail("Could not create a private staging directory");
    LocalMemory sid(raw_sid);
    std::wstring sddl = L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + std::wstring(raw_sid) + L")";
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &descriptor, nullptr))
        winfail("Could not protect the staging directory");
    LocalMemory security(descriptor);
    SECURITY_ATTRIBUTES sa{ static_cast<DWORD>(sizeof(SECURITY_ATTRIBUTES)), descriptor, FALSE };
    for (int i = 0; i < 8; ++i) {
        fs::path dir = base / random_name();
        if (CreateDirectoryW(dir.c_str(), &sa)) return dir;
        if (GetLastError() != ERROR_ALREADY_EXISTS) winfail("Could not create the staging directory");
    }
    fail("Could not reserve a unique staging directory");
}
struct PrivateDirectory final {
    fs::path path = make_private_directory();
    ~PrivateDirectory() {
        std::error_code ec;
        fs::remove_all(path, ec);
        if (ec) OutputDebugStringW(L"Downbound Setup: private temporary directory cleanup failed.\n");
    }
};
std::wstring quote(const fs::path& p) { return L"\"" + p.wstring() + L"\""; }
DWORD run(const fs::path& exe, const std::wstring& arguments, DWORD flags, DWORD timeout, const wchar_t* cwd) {
    std::wstring command = quote(exe);
    if (!arguments.empty()) command += L" " + arguments;
    STARTUPINFOW startup{};
    startup.cb = static_cast<DWORD>(sizeof(startup));
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE, flags,
        nullptr, cwd, &startup, &process)) winfail("Could not start an installer component");
    Handle child(process.hProcess), thread(process.hThread);
    DWORD wait = WaitForSingleObject(child.value, timeout);
    if (wait == WAIT_TIMEOUT) {
        if (!TerminateProcess(child.value, ERROR_TIMEOUT)) winfail("Could not stop a timed-out extraction");
        WaitForSingleObject(child.value, INFINITE);
        fail("Preparing the installer timed out");
    }
    if (wait != WAIT_OBJECT_0) winfail("Waiting for an installer component failed");
    DWORD exit_code = 2;
    if (!GetExitCodeProcess(child.value, &exit_code)) winfail("Could not read an installer component result");
    return exit_code;
}
bool silent_requested() {
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv == nullptr) return false;
    LocalMemory memory(argv);
    for (int i = 1; i < argc; ++i) {
        if (_wcsnicmp(argv[i], L"/D=", 3) == 0 || _wcsnicmp(argv[i], L"_?=", 3) == 0) break;
        if (_wcsicmp(argv[i], L"/S") == 0) return true;
    }
    return false;
}
// Translate a loaded resource address into its validated raw PE section offset.
std::uint64_t engine_file_offset(Blob engine) {
    const auto* base = reinterpret_cast<const unsigned char*>(GetModuleHandleW(nullptr));
    if (base == nullptr) winfail("Could not identify installer image");
    const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE || dos->e_lfanew < 0) fail("Invalid installer image");
    const auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS64*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE || nt->OptionalHeader.Magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC)
        fail("Invalid installer PE header");
    const auto image_base = reinterpret_cast<std::uintptr_t>(base);
    const auto address = reinterpret_cast<std::uintptr_t>(engine.data);
    if (address < image_base) fail("Invalid resource address");
    const auto rva = static_cast<std::uint64_t>(address - image_base);
    if (rva >= nt->OptionalHeader.SizeOfImage ||
        engine.size > static_cast<std::uint64_t>(nt->OptionalHeader.SizeOfImage) - rva)
        fail("Resource exceeds image bounds");
    const auto* section = IMAGE_FIRST_SECTION(nt);
    for (WORD i = 0; i < nt->FileHeader.NumberOfSections; ++i) {
        const auto start = static_cast<std::uint64_t>(section[i].VirtualAddress);
        const auto raw_size = static_cast<std::uint64_t>(section[i].SizeOfRawData);
        if (rva < start || rva - start > raw_size || engine.size > raw_size - (rva - start)) continue;
        return static_cast<std::uint64_t>(section[i].PointerToRawData) + (rva - start);
    }
    fail("Engine has no complete on-disk section");
}
fs::path own_image_path() {
    std::vector<wchar_t> path(32768);
    const DWORD length = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    if (length == 0 || length >= static_cast<DWORD>(path.size())) winfail("Could not locate installer image");
    return fs::path(std::wstring(path.data(), length));
}
void require_engine_region(HANDLE source, std::uint64_t offset) {
    LARGE_INTEGER length{};
    if (!GetFileSizeEx(source, &length)) winfail("Could not measure installer image");
    if (length.QuadPart <= 0 || offset > static_cast<std::uint64_t>(length.QuadPart) ||
        kEngineSize > static_cast<std::uint64_t>(length.QuadPart) - offset ||
        kEngineSize > MAXDWORD) fail("Engine exceeds installer file bounds");
    Handle mapping(CreateFileMappingW(source, nullptr, PAGE_READONLY, 0, 0, nullptr));
    if (mapping.value == nullptr) winfail("Could not map original installer");
    const auto* data = static_cast<const unsigned char*>(MapViewOfFile(mapping.value, FILE_MAP_READ, 0, 0, 0));
    if (data == nullptr) winfail("Could not read original installer");
    Bytes actual{};
    try { actual = hash_bytes(data + static_cast<size_t>(offset), static_cast<DWORD>(kEngineSize)); }
    catch (...) { UnmapViewOfFile(data); throw; }
    if (!UnmapViewOfFile(data)) winfail("Could not release installer mapping");
    if (actual != kEngineHash) fail("Original engine SHA-256 does not match");
}

DWORD execute(const std::wstring& arguments) {
    Blob archive = resource(101), engine = resource(102), decoder = resource(103);
    require_blob(archive, kArchiveSize, kArchiveHash);
    require_blob(engine, kEngineSize, kEngineHash);
    require_blob(decoder, kDecoderSize, kDecoderHash);
    const auto source_path = own_image_path();
    Handle original = open_checked(source_path, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING);
    const auto engine_offset = engine_file_offset(engine);
    require_engine_region(original.value, engine_offset);
    PrivateDirectory staging;
    const fs::path archive_path = staging.path / L"shell.7z";
    const fs::path decoder_path = staging.path / L"7za.exe";
    const fs::path shell_path = staging.path / L"Downbound.Setup.exe";
    write_blob(archive_path, archive);
    write_blob(decoder_path, decoder);
    {
        Handle archive_file = open_checked(archive_path, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING);
        Handle decoder_file = open_checked(decoder_path, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING);
        require_file(archive_file.value, kArchiveSize, kArchiveHash);
        require_file(decoder_file.value, kDecoderSize, kDecoderHash);
        std::wstring options = L"x -y -bd -bb0 -bso0 -bsp0 -bse0 -o" + quote(staging.path) +
            L" " + quote(archive_path) + L" Downbound.Setup.exe";
        if (run(decoder_path, options, CREATE_NO_WINDOW, 300000, staging.path.c_str()) != 0)
            fail("Extracting the branded installer failed");
    }
    {
        Handle shell = open_checked(shell_path, GENERIC_READ | GENERIC_WRITE, 0, OPEN_EXISTING);
        if (!FlushFileBuffers(shell.value)) winfail("Could not flush branded installer");
        require_file(shell.value, kShellSize, kShellHash);
    }
    Handle shell = open_checked(shell_path, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING);
    require_file(shell.value, kShellSize, kShellHash);
    const auto offset_text = std::to_wstring(engine_offset);
    if (!SetEnvironmentVariableW(L"DOWNBOUND_BOOTSTRAP_SOURCE", source_path.c_str()) ||
        !SetEnvironmentVariableW(L"DOWNBOUND_BOOTSTRAP_OFFSET", offset_text.c_str()))
        winfail("Could not establish installer payload handoff");
    return run(shell_path, arguments, 0, INFINITE, nullptr);
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR command_line, int) {
    try {
        return static_cast<int>(execute(command_line != nullptr ? command_line : L""));
    } catch (const std::exception& error) {
        std::string detail(error.what());
        std::wstring message(detail.begin(), detail.end());
        OutputDebugStringW((L"Downbound Setup: " + message + L"\n").c_str());
        if (!silent_requested())
            MessageBoxW(nullptr, (L"Downbound Setup could not prepare the installer.\n\n" + message).c_str(),
                L"Downbound Setup", MB_OK | MB_ICONERROR);
        return 2;
    }
}