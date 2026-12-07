import test from "node:test";
import assert from "node:assert/strict";
import {downloadHealthKey} from "./download-health.mjs";
const cases=[
 ["disk code wins over misleading digits",{errorCode:"ENOSPC",error:"disk full at C:\\403\\file"},"healthDisk"],
 ["checksum wins over permission wording",{errorCode:"CHECKSUM_MISMATCH",error:"permission denied"},"healthVerification"],
 ["invalid media",{errorCode:"INVALID_MEDIA"},"healthVerification"],
 ["changed file",{errorCode:"SOURCE_CHANGED"},"healthChanged"],
 ["changed FTP file",{errorCode:"FTP_SOURCE_CHANGED"},"healthChanged"],
 ["blocked site",{errorCode:"SITE_BLOCKED"},"healthDenied"],
 ["source page",{errorCode:"SOURCE_PAGE"},"healthSourcePage"],
 ["playback expired",{errorCode:"PLAYBACK_EXPIRED"},"healthPlaybackExpired"],
 ["unverified replacement",{errorCode:"RECOVERY_FILE_UNVERIFIED"},"healthChanged"],
 ["explicit browser authentication",{errorCode:"AUTH_REQUIRED"},"healthAuth"],
 ["untrusted certificate",{errorCode:"CERTIFICATE_ERROR"},"healthTls"],
 ["TLS failure",{errorCode:"ERR_TLS_CERT_ALTNAME_INVALID",error:"403"},"healthTls"],
 ["destination conflict",{errorCode:"EEXIST"},"healthDestinationConflict"],
 ["connection reset",{errorCode:"ECONNRESET"},"healthRetry"],
 ["HTTP 401",{error:"HTTP 401"},"healthAuthorization"],
 ["HTTP 403",{error:"HTTP 403: Forbidden"},"healthDenied"],
 ["HTTP 404",{error:"HTTP 404"},"healthExpired"],
 ["HTTP 410",{error:"HTTP 410"},"healthExpired"],
 ["HTTP 429",{error:"HTTP 429"},"healthThrottled"],
 ["HTTP 503",{error:"HTTP 503"},"healthRetry"],
 ["HTTP 400",{error:"HTTP 400"},"healthUnknown"],
 ["canonical old disk error",{error:"ENOSPC: no space left"},"healthDisk"],
 ["untrusted digits",{error:"could not process item 403"},"healthUnknown"],
 ["untrusted disk wording",{error:"a remote file called disk failed"},"healthUnknown"],
 ["unknown explicit code",{errorCode:"CUSTOM",error:"HTTP 403"},"healthUnknown"],
 ["unknown failure",{error:"Something went wrong"},"healthUnknown"],
 ["no failure details",{},"healthUnknown"],
 ["session required is not diagnosis",{sessionRequired:true,errorCode:"ENOSPC"},"healthDisk"],
 ["retry pending",{status:"retrying",errorCode:"CHECKSUM_MISMATCH",error:"old failure"},"healthRetryPending"],
 ["ordinary paused",{status:"paused",errorCode:"AUTH_REQUIRED",error:null},"healthPaused"],
 ["paused browser recovery",{status:"paused",errorCode:"AUTH_REQUIRED",error:"browser required"},"healthAuth"],
 ["stale active error",{status:"downloading",errorCode:"ENOSPC",error:"old failure"},"healthActive"],
 ["queued",{status:"queued",error:"old failure"},"healthScheduled"],
 ["processing",{status:"processing"},"healthProcessing"],
 ["torrent waiting",{kind:"torrent",status:"connecting",peers:0},"healthPeers"],
 ["torrent connected",{kind:"torrent",status:"downloading",peers:2},"healthActive"],
 ["explicit HTTP code",{errorCode:"HTTP_429"},"healthThrottled"],
 ["prototype key",{errorCode:"__proto__"},"healthUnknown"],
];
for(const [name,input,key] of cases)test(name,()=>assert.equal(downloadHealthKey({status:"failed",...input}),"enhance."+key));
test("SFTP missing credentials only overrides stopped transfers",()=>{
 const item={url:"sftp://example.test/file",sftpNeedsAuth:true,errorCode:"ENOSPC"};
 assert.equal(downloadHealthKey({...item,status:"failed"}),"sftp.required");
 assert.equal(downloadHealthKey({...item,status:"downloading"}),"enhance.healthActive");
});
