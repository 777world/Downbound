#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <windows.h>
#include <iphlpapi.h>
#include <fwpmu.h>
#include <shellapi.h>
#include <objbase.h>
#include <filesystem>
#include <vector>
#include <array>
#include <string>
#include <sstream>
#include <iostream>
#include <algorithm>
#include <cwctype>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <cstdio>

#pragma comment(lib, "Fwpuclnt.lib")
#pragma comment(lib, "Iphlpapi.lib")
#pragma comment(lib, "Shell32.lib")
#pragma comment(lib, "Ole32.lib")

namespace fs = std::filesystem;
constexpr DWORD FWP_E_FILTER_NOT_FOUND_VALUE = 0x80320003;
constexpr DWORD FWP_E_LAYER_NOT_FOUND_VALUE = 0x80320004;
constexpr DWORD FWP_E_PROVIDER_NOT_FOUND_VALUE = 0x80320005;
constexpr DWORD FWP_E_SUBLAYER_NOT_FOUND_VALUE = 0x80320007;
constexpr DWORD FWP_E_ALREADY_EXISTS_VALUE = 0x80320009;
constexpr UINT32 LOOPBACK_FLAG = FWP_CONDITION_FLAG_IS_LOOPBACK;

const wchar_t* FILTER_KEYS[6][2][2] = {
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C31111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C31112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C31211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C31212}"}},
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C32111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C32112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C32211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C32212}"}},
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C33111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C33112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C33211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C33212}"}},
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C34111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C34112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C34211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C34212}"}},
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C35111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C35112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C35211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C35212}"}},
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C36111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C36112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C36211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C36212}"}}
};
const wchar_t* DNS_FILTER_KEYS[2][2][2] = {
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C37111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C37112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C37211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C37212}"}},
    {{L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C38111}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C38112}"}, {L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C38211}", L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C38212}"}}
};
const wchar_t* PROVIDER_KEY_TEXT = L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C30001}";
const wchar_t* SUBLAYER_KEY_TEXT = L"{7E67B7F1-4B63-4F29-9B2A-8E58C7C30002}";
const wchar_t* PROVIDER_NAME = L"Downbound VPN Kill Switch";
const wchar_t* SUBLAYER_NAME = L"Downbound VPN Egress Guard";

std::wstring ModulePath() {
    std::vector<wchar_t> buffer(32768);
    DWORD size = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
    if (!size || size >= buffer.size()) throw std::runtime_error("Could not resolve the network guard executable path.");
    return std::wstring(buffer.data(), size);
}
GUID ParseGuid(const wchar_t* text) {
    GUID value{};
    HRESULT hr = CLSIDFromString(text, &value);
    if (FAILED(hr)) throw std::runtime_error("Invalid internal WFP identifier.");
    return value;
}
std::string Utf8(const std::wstring& value) {
    if (value.empty()) return {};
    int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0, nullptr, nullptr);
    if (!size) return {};
    std::string out(static_cast<size_t>(size), '\0');
    WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), out.data(), size, nullptr, nullptr);
    return out;
}
std::wstring JsonEscape(const std::wstring& value) {
    std::wstring out;
    for (wchar_t c : value) {
        if (c == L'"') out += L"\\\"";
        else if (c == L'\\') out += L"\\\\";
        else if (c == L'\n') out += L"\\n";
        else if (c == L'\r') out += L"\\r";
        else if (c == L'\t') out += L"\\t";
        else if (c < 0x20) out += L" ";
        else out += c;
    }
    return out;
}
void WriteOut(const std::wstring& value) {
    std::string bytes = Utf8(value);
    DWORD written = 0;
    HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    if (output && output != INVALID_HANDLE_VALUE && !bytes.empty())
        WriteFile(output, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
}
void WriteErr(const std::wstring& value) {
    std::string bytes = Utf8(value + L"\n");
    DWORD written = 0;
    HANDLE output = GetStdHandle(STD_ERROR_HANDLE);
    if (output && output != INVALID_HANDLE_VALUE && !bytes.empty())
        WriteFile(output, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
}
std::wstring WinError(DWORD code) {
    wchar_t* message = nullptr;
    DWORD n = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
        nullptr, code, 0, reinterpret_cast<wchar_t*>(&message), 0, nullptr);
    std::wstring result = n && message ? std::wstring(message, n) : L"Windows error " + std::to_wstring(code);
    if (message) LocalFree(message);
    while (!result.empty() && (result.back() == L'\r' || result.back() == L'\n' || result.back() == L' ')) result.pop_back();
    return result;
}
std::wstring GuidText(const GUID& guid) {
    wchar_t text[64]{};
    if (!StringFromGUID2(guid, text, 64)) return L"";
    return text;
}
std::wstring AdapterStatus(IF_OPER_STATUS status) {
    switch (status) {
        case IfOperStatusUp: return L"up";
        case IfOperStatusDown: return L"down";
        case IfOperStatusTesting: return L"testing";
        case IfOperStatusUnknown: return L"unknown";
        case IfOperStatusDormant: return L"dormant";
        case IfOperStatusNotPresent: return L"not-present";
        case IfOperStatusLowerLayerDown: return L"lower-layer-down";
        default: return L"unknown";
    }
}
std::wstring AdapterJson() {
    ULONG size = 16 * 1024;
    std::vector<BYTE> buffer(size);
    ULONG result = ERROR_BUFFER_OVERFLOW;
    for (int attempt = 0; attempt < 4 && result == ERROR_BUFFER_OVERFLOW; ++attempt) {
        result = GetAdaptersAddresses(AF_UNSPEC, GAA_FLAG_INCLUDE_PREFIX, nullptr,
            reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data()), &size);
        if (result == ERROR_BUFFER_OVERFLOW) buffer.resize(size);
    }
    if (result != NO_ERROR) throw std::runtime_error("Could not enumerate network adapters.");
    std::wostringstream out;
    out << L"{\"available\":true,\"adapters\":[";
    bool first = true;
    auto* current = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());
    for (; current; current = current->Next) {
        if (current->IfType == IF_TYPE_SOFTWARE_LOOPBACK || current->Luid.Value == 0) continue;
        if (!first) out << L",";
        first = false;
        const std::wstring name = current->FriendlyName ? current->FriendlyName : L"";
        const std::wstring description = current->Description ? current->Description : L"";
        GUID interfaceGuid{};
        if (ConvertInterfaceLuidToGuid(&current->Luid, &interfaceGuid) != NO_ERROR) interfaceGuid = current->NetworkGuid;
        out << L"{\"name\":\"" << JsonEscape(name)
            << L"\",\"description\":\"" << JsonEscape(description)
            << L"\",\"guid\":\"" << GuidText(interfaceGuid)
            << L"\",\"luid\":\"" << current->Luid.Value
            << L"\",\"ifIndex\":" << current->IfIndex
            << L",\"type\":" << current->IfType
            << L",\"status\":\"" << AdapterStatus(current->OperStatus)
            << L"\",\"isUp\":" << (current->OperStatus == IfOperStatusUp ? L"true" : L"false") << L"}";
    }
    out << L"]}";
    return out.str();
}
bool IsElevated() {
    HANDLE token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
    TOKEN_ELEVATION elevation{};
    DWORD size = 0;
    const BOOL ok = GetTokenInformation(token, TokenElevation, &elevation, sizeof(elevation), &size);
    CloseHandle(token);
    return ok && elevation.TokenIsElevated != 0;
}
std::wstring QuoteArg(const std::wstring& value) {
    if (!value.empty() && value.find_first_of(L" \t\n\v\"") == std::wstring::npos) return value;
    std::wstring out = L"\"";
    size_t slashes = 0;
    for (wchar_t c : value) {
        if (c == L'\\') { ++slashes; continue; }
        if (c == L'"') {
            out.append(slashes * 2 + 1, L'\\');
            out += L'"';
            slashes = 0;
            continue;
        }
        out.append(slashes, L'\\');
        slashes = 0;
        out += c;
    }
    out.append(slashes * 2, L'\\');
    out += L'"';
    return out;
}
DWORD ElevateAndWait(int argc, wchar_t** argv) {
    const std::wstring module = ModulePath();
    std::wstring params;
    for (int i = 1; i < argc; ++i) {
        if (!params.empty()) params += L" ";
        params += QuoteArg(argv[i]);
    }
    SHELLEXECUTEINFOW info{};
    info.cbSize = sizeof(info);
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = L"runas";
    info.lpFile = module.c_str();
    info.lpParameters = params.c_str();
    info.nShow = SW_HIDE;
    if (!ShellExecuteExW(&info)) {
        const DWORD error = GetLastError();
        WriteErr(L"Administrator approval was not granted: " + WinError(error));
        return error;
    }
    WaitForSingleObject(info.hProcess, INFINITE);
    DWORD exitCode = ERROR_GEN_FAILURE;
    GetExitCodeProcess(info.hProcess, &exitCode);
    CloseHandle(info.hProcess);
    if (exitCode == 0) WriteOut(L"{\"ok\":true,\"elevated\":true}");
    else WriteErr(L"VPN filter operation failed in the elevated process (exit " + std::to_wstring(exitCode) + L").");
    return exitCode;
}
bool IsAbsoluteFile(const fs::path& value) {
    if (!value.is_absolute()) return false;
    const DWORD attrs = GetFileAttributesW(value.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
}
struct AppPath { int role; std::wstring label; fs::path path; };
std::vector<AppPath> BuildAppPaths(const fs::path& userData) {
    const fs::path helperDir = fs::path(ModulePath()).parent_path();
    fs::path appDir = helperDir.parent_path();
    if (!IsAbsoluteFile(appDir / L"Downbound.exe")) appDir = appDir.parent_path();
    const fs::path app = appDir / L"Downbound.exe";
    if (!IsAbsoluteFile(app)) throw std::runtime_error("Could not locate the installed Downbound.exe next to its packaged resources.");
    std::vector<AppPath> result;
    result.push_back({0, L"Downbound", app});
    const fs::path ffmpeg = helperDir / L"ffmpeg.exe";
    const fs::path ffprobe = helperDir / L"ffprobe.exe";
    const fs::path managedYt = userData / L"tools" / L"yt-dlp.exe";
    const fs::path bundledYt = helperDir / L"yt-dlp.exe";
    if (IsAbsoluteFile(ffmpeg)) result.push_back({1, L"FFmpeg", ffmpeg});
    if (IsAbsoluteFile(ffprobe)) result.push_back({2, L"FFprobe", ffprobe});
    if (IsAbsoluteFile(managedYt)) result.push_back({3, L"yt-dlp (managed)", managedYt});
    if (IsAbsoluteFile(bundledYt)) result.push_back({4, L"yt-dlp (bundled)", bundledYt});
    return result;
}
fs::path ValidateUserData(const wchar_t* value) {
    if (!value || !*value) throw std::runtime_error("The Downbound user-data path is missing.");
    fs::path path(value);
    if (!path.is_absolute() || path.native().find(L'\0') != std::wstring::npos)
        throw std::runtime_error("The Downbound user-data path must be absolute.");
    return path.lexically_normal();
}
bool AdapterIsUp(UINT64 luid) {
    ULONG size = 16 * 1024;
    std::vector<BYTE> buffer(size);
    ULONG result = ERROR_BUFFER_OVERFLOW;
    for (int attempt = 0; attempt < 4 && result == ERROR_BUFFER_OVERFLOW; ++attempt) {
        result = GetAdaptersAddresses(AF_UNSPEC, GAA_FLAG_INCLUDE_PREFIX, nullptr,
            reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data()), &size);
        if (result == ERROR_BUFFER_OVERFLOW) buffer.resize(size);
    }
    if (result != NO_ERROR) return false;
    auto* current = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());
    for (; current; current = current->Next)
        if (current->Luid.Value == luid && current->OperStatus == IfOperStatusUp &&
            current->IfType != IF_TYPE_SOFTWARE_LOOPBACK) return true;
    return false;
}
void Check(DWORD result, const char* operation) {
    if (result != ERROR_SUCCESS)
        throw std::runtime_error(std::string(operation) + " failed (0x" + [] (DWORD v) {
            char b[9]{}; sprintf_s(b, "%08lX", static_cast<unsigned long>(v)); return std::string(b);
        }(result) + ").");
}
void DeleteFilterIfPresent(HANDLE engine, const GUID& key) {
    DWORD result = FwpmFilterDeleteByKey0(engine, &key);
    if (result != ERROR_SUCCESS && result != FWP_E_FILTER_NOT_FOUND_VALUE) Check(result, "FwpmFilterDeleteByKey0");
}
void EnsureProviderAndSublayer(HANDLE engine) {
    GUID providerKey = ParseGuid(PROVIDER_KEY_TEXT);
    GUID sublayerKey = ParseGuid(SUBLAYER_KEY_TEXT);
    FWPM_PROVIDER0 provider{};
    provider.providerKey = providerKey;
    provider.displayData.name = const_cast<wchar_t*>(PROVIDER_NAME);
    provider.displayData.description = const_cast<wchar_t*>(L"Persistent per-application VPN egress restrictions with reauthorization coverage");
    provider.flags = FWPM_PROVIDER_FLAG_PERSISTENT;
    DWORD result = FwpmProviderAdd0(engine, &provider, nullptr);
    if (result != ERROR_SUCCESS && result != FWP_E_ALREADY_EXISTS_VALUE) Check(result, "FwpmProviderAdd0");
    FWPM_SUBLAYER0 sublayer{};
    sublayer.subLayerKey = sublayerKey;
    sublayer.displayData.name = const_cast<wchar_t*>(SUBLAYER_NAME);
    sublayer.displayData.description = const_cast<wchar_t*>(L"Blocks Downbound and Windows DNS traffic outside the selected VPN adapter");
    sublayer.flags = FWPM_SUBLAYER_FLAG_PERSISTENT;
    sublayer.providerKey = const_cast<GUID*>(&providerKey);
    sublayer.weight = 0xFFFF;
    result = FwpmSubLayerAdd0(engine, &sublayer, nullptr);
    if (result != ERROR_SUCCESS && result != FWP_E_ALREADY_EXISTS_VALUE) Check(result, "FwpmSubLayerAdd0");
}
void AddAppFilter(HANDLE engine, const AppPath& app, UINT64 luid, int family, bool arrival) {
    FWP_BYTE_BLOB* appId = nullptr;
    DWORD result = FwpmGetAppIdFromFileName0(app.path.c_str(), &appId);
    Check(result, "FwpmGetAppIdFromFileName0");
    try {
        GUID providerKey = ParseGuid(PROVIDER_KEY_TEXT);
        GUID sublayerKey = ParseGuid(SUBLAYER_KEY_TEXT);
        const GUID filterKey = ParseGuid(FILTER_KEYS[app.role][family][arrival ? 1 : 0]);
        std::array<FWPM_FILTER_CONDITION0, 3> conditions{};
        conditions[0].fieldKey = FWPM_CONDITION_ALE_APP_ID;
        conditions[0].matchType = FWP_MATCH_EQUAL;
        conditions[0].conditionValue.type = FWP_BYTE_BLOB_TYPE;
        conditions[0].conditionValue.byteBlob = appId;
        conditions[1].fieldKey = arrival ? FWPM_CONDITION_IP_ARRIVAL_INTERFACE : FWPM_CONDITION_IP_NEXTHOP_INTERFACE;
        conditions[1].matchType = FWP_MATCH_NOT_EQUAL;
        conditions[1].conditionValue.type = FWP_UINT64;
        conditions[1].conditionValue.uint64 = &luid;
        conditions[2].fieldKey = FWPM_CONDITION_FLAGS;
        conditions[2].matchType = FWP_MATCH_FLAGS_NONE_SET;
        conditions[2].conditionValue.type = FWP_UINT32;
        conditions[2].conditionValue.uint32 = LOOPBACK_FLAG;
        DeleteFilterIfPresent(engine, filterKey);
        FWPM_FILTER0 filter{};
        filter.filterKey = filterKey;
        const std::wstring title = L"Downbound VPN block: " + app.label + (arrival ? L" response-arrival " : L" next-hop ") + (family == 0 ? L" IPv4" : L" IPv6");
        filter.displayData.name = const_cast<wchar_t*>(title.c_str());
        filter.displayData.description = const_cast<wchar_t*>(L"Blocks outbound connections on non-VPN next hops and reauthorized responses arriving outside the selected VPN tunnel. Loopback is exempt.");
        filter.flags = FWPM_FILTER_FLAG_PERSISTENT;
        filter.providerKey = const_cast<GUID*>(&providerKey);
        filter.layerKey = family == 0 ? FWPM_LAYER_ALE_AUTH_CONNECT_V4 : FWPM_LAYER_ALE_AUTH_CONNECT_V6;
        filter.subLayerKey = sublayerKey;
        filter.weight.type = FWP_EMPTY;
        filter.numFilterConditions = static_cast<UINT32>(conditions.size());
        filter.filterCondition = conditions.data();
        filter.action.type = FWP_ACTION_BLOCK;
        UINT64 id = 0;
        result = FwpmFilterAdd0(engine, &filter, nullptr, &id);
        Check(result, "FwpmFilterAdd0 (application)");
    } catch (...) {
        FwpmFreeMemory0(reinterpret_cast<void**>(&appId));
        throw;
    }
    FwpmFreeMemory0(reinterpret_cast<void**>(&appId));
}
void AddDnsFilter(HANDLE engine, UINT64 luid, int protocolIndex, int family, bool arrival) {
    wchar_t systemDir[MAX_PATH]{};
    UINT size = GetSystemDirectoryW(systemDir, MAX_PATH);
    if (!size || size >= MAX_PATH) throw std::runtime_error("Could not locate the Windows DNS Client executable.");
    fs::path svchost = fs::path(systemDir) / L"svchost.exe";
    if (!IsAbsoluteFile(svchost)) throw std::runtime_error("Windows svchost.exe was not found.");
    FWP_BYTE_BLOB* appId = nullptr;
    DWORD result = FwpmGetAppIdFromFileName0(svchost.c_str(), &appId);
    Check(result, "FwpmGetAppIdFromFileName0 (DNS)");
    try {
        GUID providerKey = ParseGuid(PROVIDER_KEY_TEXT);
        GUID sublayerKey = ParseGuid(SUBLAYER_KEY_TEXT);
        const GUID filterKey = ParseGuid(DNS_FILTER_KEYS[protocolIndex][family][arrival ? 1 : 0]);
        const UINT8 protocol = static_cast<UINT8>(protocolIndex == 0 ? IPPROTO_UDP : IPPROTO_TCP);
        const UINT16 port = 53;
        std::array<FWPM_FILTER_CONDITION0, 5> conditions{};
        conditions[0].fieldKey = FWPM_CONDITION_ALE_APP_ID;
        conditions[0].matchType = FWP_MATCH_EQUAL;
        conditions[0].conditionValue.type = FWP_BYTE_BLOB_TYPE;
        conditions[0].conditionValue.byteBlob = appId;
        conditions[1].fieldKey = arrival ? FWPM_CONDITION_IP_ARRIVAL_INTERFACE : FWPM_CONDITION_IP_NEXTHOP_INTERFACE;
        conditions[1].matchType = FWP_MATCH_NOT_EQUAL;
        conditions[1].conditionValue.type = FWP_UINT64;
        conditions[1].conditionValue.uint64 = &luid;
        conditions[2].fieldKey = FWPM_CONDITION_FLAGS;
        conditions[2].matchType = FWP_MATCH_FLAGS_NONE_SET;
        conditions[2].conditionValue.type = FWP_UINT32;
        conditions[2].conditionValue.uint32 = LOOPBACK_FLAG;
        conditions[3].fieldKey = FWPM_CONDITION_IP_REMOTE_PORT;
        conditions[3].matchType = FWP_MATCH_EQUAL;
        conditions[3].conditionValue.type = FWP_UINT16;
        conditions[3].conditionValue.uint16 = port;
        conditions[4].fieldKey = FWPM_CONDITION_IP_PROTOCOL;
        conditions[4].matchType = FWP_MATCH_EQUAL;
        conditions[4].conditionValue.type = FWP_UINT8;
        conditions[4].conditionValue.uint8 = protocol;
        DeleteFilterIfPresent(engine, filterKey);
        FWPM_FILTER0 filter{};
        filter.filterKey = filterKey;
        const std::wstring title = L"Downbound VPN DNS block: " + std::wstring(protocolIndex == 0 ? L"UDP" : L"TCP") + (arrival ? L" response-arrival " : L" next-hop ") + (family == 0 ? L" IPv4" : L" IPv6");
        filter.displayData.name = const_cast<wchar_t*>(title.c_str());
        filter.displayData.description = const_cast<wchar_t*>(L"Restricts Windows DNS Client queries to the selected VPN interface.");
        filter.flags = FWPM_FILTER_FLAG_PERSISTENT;
        filter.providerKey = const_cast<GUID*>(&providerKey);
        filter.layerKey = family == 0 ? FWPM_LAYER_ALE_AUTH_CONNECT_V4 : FWPM_LAYER_ALE_AUTH_CONNECT_V6;
        filter.subLayerKey = sublayerKey;
        filter.weight.type = FWP_EMPTY;
        filter.numFilterConditions = static_cast<UINT32>(conditions.size());
        filter.filterCondition = conditions.data();
        filter.action.type = FWP_ACTION_BLOCK;
        UINT64 id = 0;
        result = FwpmFilterAdd0(engine, &filter, nullptr, &id);
        Check(result, "FwpmFilterAdd0 (DNS)");
    } catch (...) {
        FwpmFreeMemory0(reinterpret_cast<void**>(&appId));
        throw;
    }
    FwpmFreeMemory0(reinterpret_cast<void**>(&appId));
}
HANDLE OpenEngine() {
    HANDLE engine = nullptr;
    DWORD result = FwpmEngineOpen0(nullptr, RPC_C_AUTHN_WINNT, nullptr, nullptr, &engine);
    Check(result, "FwpmEngineOpen0");
    return engine;
}
void Enable(UINT64 luid, const fs::path& userData) {
    if (!AdapterIsUp(luid)) throw std::runtime_error("The selected VPN adapter is not currently up. Re-select the active tunnel adapter.");
    const auto apps = BuildAppPaths(userData);
    HANDLE engine = OpenEngine();
    bool transaction = false;
    try {
        Check(FwpmTransactionBegin0(engine, 0), "FwpmTransactionBegin0");
        transaction = true;
        EnsureProviderAndSublayer(engine);
        for (const auto& app : apps) {
            for (int family = 0; family < 2; ++family) {
                AddAppFilter(engine, app, luid, family, false);
                AddAppFilter(engine, app, luid, family, true);
            }
        }
        for (int protocol = 0; protocol < 2; ++protocol)
            for (int family = 0; family < 2; ++family) {
                AddDnsFilter(engine, luid, protocol, family, false);
                AddDnsFilter(engine, luid, protocol, family, true);
            }
        Check(FwpmTransactionCommit0(engine), "FwpmTransactionCommit0");
        transaction = false;
    } catch (...) {
        if (transaction) FwpmTransactionAbort0(engine);
        FwpmEngineClose0(engine);
        throw;
    }
    FwpmEngineClose0(engine);
}
void Disable() {
    HANDLE engine = OpenEngine();
    bool transaction = false;
    try {
        Check(FwpmTransactionBegin0(engine, 0), "FwpmTransactionBegin0");
        transaction = true;
        for (int role = 0; role < 6; ++role)
            for (int family = 0; family < 2; ++family)
                for (int pathType = 0; pathType < 2; ++pathType)
                    DeleteFilterIfPresent(engine, ParseGuid(FILTER_KEYS[role][family][pathType]));
        for (int protocol = 0; protocol < 2; ++protocol)
            for (int family = 0; family < 2; ++family)
                for (int pathType = 0; pathType < 2; ++pathType)
                    DeleteFilterIfPresent(engine, ParseGuid(DNS_FILTER_KEYS[protocol][family][pathType]));
        GUID sublayerKey = ParseGuid(SUBLAYER_KEY_TEXT);
        DWORD result = FwpmSubLayerDeleteByKey0(engine, &sublayerKey);
        if (result != ERROR_SUCCESS && result != FWP_E_SUBLAYER_NOT_FOUND_VALUE) Check(result, "FwpmSubLayerDeleteByKey0");
        GUID providerKey = ParseGuid(PROVIDER_KEY_TEXT);
        result = FwpmProviderDeleteByKey0(engine, &providerKey);
        if (result != ERROR_SUCCESS && result != FWP_E_PROVIDER_NOT_FOUND_VALUE) Check(result, "FwpmProviderDeleteByKey0");
        Check(FwpmTransactionCommit0(engine), "FwpmTransactionCommit0");
        transaction = false;
    } catch (...) {
        if (transaction) FwpmTransactionAbort0(engine);
        FwpmEngineClose0(engine);
        throw;
    }
    FwpmEngineClose0(engine);
}
struct FilterStatus { int count = 0; UINT64 luid = 0; };
FilterStatus ReadStatus(const fs::path& userData) {
    const auto apps = BuildAppPaths(userData);
    HANDLE engine = OpenEngine();
    FilterStatus status;
    auto inspect = [&](const GUID& key) {
        FWPM_FILTER0* filter = nullptr;
        DWORD result = FwpmFilterGetByKey0(engine, &key, &filter);
        if (result == FWP_E_FILTER_NOT_FOUND_VALUE) return;
        Check(result, "FwpmFilterGetByKey0");
        status.count++;
        if (filter && filter->filterCondition) {
            for (UINT32 i = 0; i < filter->numFilterConditions; ++i) {
                const auto& c = filter->filterCondition[i];
                if ((IsEqualGUID(c.fieldKey, FWPM_CONDITION_IP_NEXTHOP_INTERFACE) ||
                     IsEqualGUID(c.fieldKey, FWPM_CONDITION_IP_ARRIVAL_INTERFACE)) &&
                    c.conditionValue.type == FWP_UINT64 && c.conditionValue.uint64) {
                    status.luid = *c.conditionValue.uint64;
                    break;
                }
            }
        }
        FwpmFreeMemory0(reinterpret_cast<void**>(&filter));
    };
    try {
        for (const auto& app : apps)
            for (int family = 0; family < 2; ++family)
                for (int pathType = 0; pathType < 2; ++pathType)
                    inspect(ParseGuid(FILTER_KEYS[app.role][family][pathType]));
        for (int protocol = 0; protocol < 2; ++protocol)
            for (int family = 0; family < 2; ++family)
                for (int pathType = 0; pathType < 2; ++pathType)
                    inspect(ParseGuid(DNS_FILTER_KEYS[protocol][family][pathType]));
    } catch (...) {
        FwpmEngineClose0(engine);
        throw;
    }
    FwpmEngineClose0(engine);
    return status;
}
std::wstring StatusJson(const fs::path& userData) {
    const auto apps = BuildAppPaths(userData);
    const int expected = static_cast<int>(apps.size()) * 4 + 8;
    const auto status = ReadStatus(userData);
    std::wostringstream out;
    out << L"{\"available\":true,\"enabled\":" << (status.count > 0 ? L"true" : L"false")
        << L",\"complete\":" << (status.count == expected ? L"true" : L"false")
        << L",\"filterCount\":" << status.count
        << L",\"expectedFilterCount\":" << expected
        << L",\"interfaceLuid\":\"" << status.luid << L"\"}";
    return out.str();
}
std::wstring PlanJson(UINT64 luid, const fs::path& userData) {
    const auto apps = BuildAppPaths(userData);
    std::wostringstream out;
    out << L"{\"interfaceLuid\":\"" << luid << L"\",\"persistent\":true,\"scope\":\"Downbound and its media tools; Windows DNS Client UDP/TCP port 53\",\"loopbackExempt\":true,\"apps\":[";
    for (size_t i = 0; i < apps.size(); ++i) {
        if (i) out << L",";
        out << L"{\"name\":\"" << JsonEscape(apps[i].label) << L"\",\"path\":\"" << JsonEscape(apps[i].path.wstring()) << L"\"}";
    }
    out << L"],\"filterCount\":" << apps.size() * 4 + 8 << L"}";
    return out.str();
}
int wmain(int argc, wchar_t** argv) {
    try {
        if (argc < 2) {
            WriteErr(L"Usage: Downbound.NetworkGuard.exe --list | --status <userData> | --plan <luid> <userData> | --enable <luid> <userData> | --disable");
            return ERROR_INVALID_PARAMETER;
        }
        const std::wstring command = argv[1];
        if (command == L"--list") {
            WriteOut(AdapterJson());
            return 0;
        }
        if (command == L"--status") {
            if (argc != 3) throw std::runtime_error("The status command requires the Downbound user-data path.");
            try { WriteOut(StatusJson(ValidateUserData(argv[2]))); }
            catch (const std::exception& e) {
                std::wstring message(e.what(), e.what() + strlen(e.what()));
                WriteOut(L"{\"available\":false,\"error\":\"" + JsonEscape(message) + L"\"}");
            }
            return 0;
        }
        if (command == L"--plan" || command == L"--enable") {
            if (argc != 4) throw std::runtime_error("The command requires a VPN interface LUID and the Downbound user-data path.");
            wchar_t* end = nullptr;
            const unsigned long long luid = _wcstoui64(argv[2], &end, 10);
            if (!end || *end || !luid) throw std::runtime_error("Invalid VPN interface LUID.");
            const fs::path userData = ValidateUserData(argv[3]);
            if (command == L"--plan") {
                WriteOut(PlanJson(static_cast<UINT64>(luid), userData));
                return 0;
            }
            if (!IsElevated()) return static_cast<int>(ElevateAndWait(argc, argv));
            Enable(static_cast<UINT64>(luid), userData);
            WriteOut(L"{\"ok\":true}");
            return 0;
        }
        if (command == L"--disable") {
            if (argc != 2) throw std::runtime_error("The disable command takes no additional arguments.");
            if (!IsElevated()) return static_cast<int>(ElevateAndWait(argc, argv));
            Disable();
            WriteOut(L"{\"ok\":true}");
            return 0;
        }
        throw std::runtime_error("Unknown network guard command.");
    } catch (const std::exception& error) {
        std::wstring message(error.what(), error.what() + strlen(error.what()));
        WriteErr(message);
        return ERROR_INVALID_PARAMETER;
    }
}
