# Đo tải giữ chỗ qua hai API replica

Chạy trên **stack Dev riêng, dữ liệu giả**. Không dùng DB test dùng chung, staging hoặc production.
Chỉ có script k6; không thêm project/package .NET, không đổi limiter hay code nghiệp vụ.

- `normal`: phân đều bệnh nhân trên 42 doctor/day, mỗi quota 30 suất.
- `contention`: tất cả tranh cùng một doctor/day, 30 suất.
- Mỗi iteration là **một POST hold**, dùng bệnh nhân, BookingAttempt và Idempotency-Key mới.
  Register, login, đọc profile và tạo BookingAttempt chạy trước đồng hồ đo. Không đo replay/AlreadyHeld.
- Hai mode × 5/10/20 hold/s × 30 giây, rồi burst 100 hold/s × 5 giây, tuần tự. Chuẩn bị 640 token thật qua login một lần.
  k6 có thể bắt đầu một iteration ở ranh giới cuối; chuẩn bị `RATE * SECONDS + 1` bệnh nhân mỗi case.
- `hold_duration` gồm cả Full; `held_duration` chỉ gồm 201. 409 `code=Full` chỉ hợp lệ ở contention.
  202/429/5xx/status khác đều làm threshold fail; ghi riêng từng mã. Không đặt SLO latency chưa được chốt.
- Sau mỗi case, trước reset: kiểm quota/counter/claim/lịch trùng, so claim với số 201 và đo delta deadlock.
  Mỗi case kiểm cả hai replica nhận hold thật bằng marker `loadRun` trong diagnostic log.

## Dựng stack riêng

PowerShell **7**, Docker Desktop Linux engine; chạy từ gốc checkout có compose hai replica.
Các đoạn dưới dùng tên riêng `sh-w5-02`; dừng nếu project/volume này đã thuộc một phép đo khác.
Không chạy công việc khác trên SQL instance này trong khoảng đo counter. Không in `docker compose config`
đã resolve, env, fixture hoặc body đăng nhập; chúng chứa password/JWT. Không bật HTTP debug k6.

```powershell
$ErrorActionPreference='Stop'
$root=Join-Path $env:TEMP 'smart-healthcare-w5-02'
New-Item -ItemType Directory -Force "$root/private","$root/results" | Out-Null
$envFile=Join-Path $env:TEMP 'smart-healthcare-w5-02.env'
# Chỉ tạo một lần cho volume mới; lần chạy lại dùng đúng env cũ, không đổi password của volume.
if(Test-Path $envFile){throw 'Env đã tồn tại: kiểm tra/reuse stack cũ trước khi tiếp tục'}
function RandomSecret { 'Aa1!'+[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)) }
$sa=RandomSecret; $app=RandomSecret; $password=RandomSecret
$jwt=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48))
@"
MSSQL_PID=Developer
MSSQL_SA_PASSWORD=$sa
SQL_APP_LOGIN=sh_w5_02
SQL_APP_PASSWORD=$app
APP_DB_CONNECTION=Server=sqlserver;Database=SmartHealthcare;User Id=sh_w5_02;Password=$app;TrustServerCertificate=True
MIGRATION_DB_CONNECTION=Server=sqlserver;Database=SmartHealthcare;User Id=sa;Password=$sa;TrustServerCertificate=True
JWT_SIGNING_KEY=$jwt
SEED_DEFAULT_PASSWORD=$password
APP_ENVIRONMENT=Development
API_IMAGE=smart-healthcare/api:w5-02-local
WORKER_IMAGE=smart-healthcare/worker:w5-02-local
API_HOST_PORT=0
API_REPLICAS=2
SQL_HOST_PORT=0
EMAIL_ENABLED=false
"@ | Set-Content $envFile -Encoding utf8NoBOM
$dc=@('compose','--env-file',$envFile,'-p','sh-w5-02','-f','compose.yaml','-f','compose.dev.yaml')
docker @dc build api worker migrator
if($LASTEXITCODE){throw 'Build failed'}
docker @dc up -d --wait --wait-timeout 180 sqlserver redis
if($LASTEXITCODE){throw 'SQL/Redis failed'}
$cidr=docker network inspect sh-w5-02_backend --format '{{(index .IPAM.Config 0).Subnet}}'
# Chỉ ở Dev: tin subnet Docker riêng để giả lập nhiều IP bệnh nhân qua Nginx.
# Mỗi IP chỉ register/login một lần, giữ nguyên limiter 10/20 lần/phút/IP.
$override=@"
services:
  api:
    environment:
      ForwardedHeaders__KnownNetworks__0: $cidr
      Logging__LogLevel__Microsoft.AspNetCore.Hosting.Diagnostics: Information
"@
$override | docker @dc -f - up -d --no-build --wait --wait-timeout 180 api worker
if($LASTEXITCODE){throw 'API/worker failed'}
docker @dc run --rm --no-deps api seed
if($LASTEXITCODE){throw 'Seed failed'}
$template=Join-Path $PWD 'infrastructure/nginx/templates/smart-healthcare.conf.template'
$snippets=Join-Path $PWD 'infrastructure/nginx/snippets'
docker run -d --name sh-w5-02-nginx --network sh-w5-02_backend --memory 128m `
  -p 127.0.0.1::80 -e PUBLIC_HOST=patient.w5-02.test -e STAFF_HOST=staff.w5-02.test `
  -e 'NGINX_ENVSUBST_FILTER=^(PUBLIC_HOST|STAFF_HOST)$' `
  --mount "type=bind,source=$template,target=/etc/nginx/templates/default.conf.template,readonly" `
  --mount "type=bind,source=$snippets,target=/etc/nginx/snippets,readonly" nginx:1.28.0-alpine3.21
if($LASTEXITCODE){throw 'Nginx failed'}
docker exec sh-w5-02-nginx nginx -t
$port=(docker port sh-w5-02-nginx 80/tcp).Split(':')[-1]
$url="http://127.0.0.1:$port"
docker pull grafana/k6:2.4.0
docker run --rm grafana/k6:2.4.0 version
```

Giữ API/worker cùng source commit. Ghi `git rev-parse HEAD`, image ID, máy/CPU/RAM,
Docker limits và health trước khi đo. SQL Server cần quyền xem DMV cho người đo; API vẫn dùng login riêng.
Counter SQL 2022 cần `VIEW SERVER PERFORMANCE STATE`; lệnh dưới dùng sa từ **env của container Dev**,
không truyền password trên command line.

## Chuẩn bị token và các ca khám

Sau khi seed, lấy ca ngày tương lai còn mở; nếu seed không tạo đủ 42 ca/1260 suất thì dừng,
không tự sửa quota trực tiếp để làm đẹp kết quả. Username/phone/prefix đều giả và riêng cho lần đo.
Đoạn này chỉ chạy **một lần**, trước các case. Token hết hạn thì dừng, tạo lại fixture bằng login,
không đưa login vào timed iteration. File `sessions.json` là pool riêng tư, không phải evidence.

```powershell
function Sql([string]$Query){
  $out=@($Query | docker exec -i sh-w5-02-sqlserver-1 /bin/bash -ec 'export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"; exec /opt/mssql-tools18/bin/sqlcmd -C -I -S localhost -U sa -d SmartHealthcare -b -h -1 -W -w 65535')
  if($LASTEXITCODE){throw "SQL failed: $($out -join [Environment]::NewLine)"}
  @($out|ForEach-Object{$_.Trim()}|Where-Object{$_})
}
$rows=Sql @'
SET NOCOUNT ON;
SELECT CONVERT(varchar(36),q.DoctorId)+'|'+CONVERT(char(10),q.ServiceDate,23)+'|'+CONVERT(varchar(8),q.Capacity)
FROM scheduling.DoctorDayQuota q JOIN [identity].Doctor d ON d.Id=q.DoctorId
WHERE q.ServiceDate>CONVERT(date,DATEADD(HOUR,7,SYSUTCDATETIME()))
AND q.IsOpen=1 AND q.SessionStatus=N'Scheduled' AND q.BookingCutoffTimeUtc>SYSUTCDATETIME() AND d.IsActive=1
ORDER BY q.ServiceDate,q.DoctorId;
'@
$sessions=@($rows|ForEach-Object{
  $p=$_.Split('|'); @{doctorId=$p[0];serviceDate=$p[1];capacity=[int]$p[2]}
})
if($sessions.Count -ne 42 -or @($sessions|Where-Object capacity -ne 30).Count){throw 'Unexpected session fixture'}
$prefix='w502_'+[Guid]::NewGuid().ToString('N').Substring(0,8)
$phoneBase=Get-Random -Minimum 100000 -Maximum 900000
$password=(Get-Content $envFile|Where-Object{$_ -like 'SEED_DEFAULT_PASSWORD=*'}).Substring('SEED_DEFAULT_PASSWORD='.Length)
@{prefix=$prefix;phoneBase=$phoneBase;proxyPort=$port;actorCount=640}|ConvertTo-Json|Set-Content "$root/private/context.json"
$actors=@(1..640|ForEach-Object -Parallel {
  $i=$_; $prefix=$using:prefix; $password=$using:password; $url=$using:url
  $user=$prefix+'_'+$i.ToString('D4')
  $phone='0987'+($using:phoneBase+$i).ToString('D6')
  $ip="198.18.$([int][Math]::Floor($i/250)).$($i%250+1)"
  $headers=@{Host='patient.w5-02.test';'Cf-Connecting-Ip'=$ip}
  $body=@{userName=$user;password=$password;phoneNumber=$phone;email=$null;createSelfProfile=$true;
    selfProfile=@{fullName="Load Patient $i";dateOfBirth='1990-01-01';gender='Male';nationalId=$null;phoneNumber=$phone;address='Synthetic load fixture'}}|ConvertTo-Json -Depth 4 -Compress
  Invoke-RestMethod "$url/auth/patient/register" -Method Post -Headers $headers -ContentType application/json -Body $body|Out-Null
  $login=Invoke-RestMethod "$url/auth/patient/login" -Method Post -Headers $headers -ContentType application/json -Body (@{userName=$user;password=$password}|ConvertTo-Json -Compress)
  $headers.Authorization="Bearer $($login.accessToken)"
  $profiles=@(Invoke-RestMethod "$url/api/patient/profiles" -Headers $headers)
  if(-not $login.accessToken -or -not $profiles[0].patientId){throw "Incomplete actor $i"}
  [pscustomobject]@{index=$i;userName=$user;patientId=$profiles[0].patientId;clientIp=$ip;accessToken=$login.accessToken}
} -ThrottleLimit 8|Sort-Object index)
if($actors.Count -ne 640){throw 'Incomplete pool; recover missing accounts before continuing'}
@{prefix=$prefix;actors=$actors;sessions=$sessions}|ConvertTo-Json -Depth 6 -Compress|Set-Content "$root/private/sessions.json" -Encoding utf8NoBOM
```

Phone-only patient được phép login theo contract hiện tại; không sửa/skip xác nhận email.
IP `198.18.*.*` chỉ là IP giả trong header của mạng Dev cô lập. Không dùng cấu hình trust subnet này ở public deployment.

## Chạy và kiểm chứng từng case

Lưu block sau vào `$env:TEMP/smart-healthcare-w5-02/run-case.ps1`. Helper chỉ reset các hold/attempt
của đúng prefix fixture, trong transaction; từ chối reset nếu có Appointment. Không xóa user/profile,
không sửa Capacity, không xóa volume hoặc dữ liệu của pool khác. Recompute HeldCount chỉ ở quota đã bị tác động.
Mỗi lần chạy phải ở gốc checkout. Không chạy hai helper song song.

```powershell
param([string]$Mode='normal',[int]$Rate=1,[int]$Seconds=1,[string]$RunId='smoke')
$ErrorActionPreference='Stop'
$root=Join-Path $env:TEMP 'smart-healthcare-w5-02'
$pool=Get-Content "$root/private/sessions.json" -Raw|ConvertFrom-Json
$ctx=Get-Content "$root/private/context.json" -Raw|ConvertFrom-Json
$prefix=$pool.prefix
if($prefix -notmatch '^w502_[a-zA-Z0-9]+$' -or $RunId -notmatch '^[a-zA-Z0-9_-]+$'){throw 'Unsafe fixture prefix/run ID'}
function Sql([string]$Query){
  $out=@($Query | docker exec -i sh-w5-02-sqlserver-1 /bin/bash -ec 'export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"; exec /opt/mssql-tools18/bin/sqlcmd -C -I -S localhost -U sa -d SmartHealthcare -b -h -1 -W -w 65535')
  if($LASTEXITCODE){throw "SQL failed: $($out -join [Environment]::NewLine)"}
  @($out|ForEach-Object{$_.Trim()}|Where-Object{$_})
}
function Snapshot {
  $rows=Sql @'
SET NOCOUNT ON;
SELECT 'start|'+CONVERT(varchar(33),sqlserver_start_time,126) FROM sys.dm_os_sys_info;
SELECT 'deadlocks|'+CONVERT(varchar(30),cntr_value) FROM sys.dm_os_performance_counters
WHERE counter_name=N'Number of Deadlocks/sec' AND instance_name=N'_Total';
'@
  $r=@{}; foreach($row in $rows){$p=$row.Split('|',2);$r[$p[0]]=$p[1]}
  if(-not $r.ContainsKey('deadlocks') -or -not $r.ContainsKey('start')){throw 'Missing SQL counter/start time'}
  $r
}
$reset=@"
SET NOCOUNT ON; SET XACT_ABORT ON; BEGIN TRAN;
DECLARE @prefix nvarchar(40)=N'$prefix';
SELECT Id INTO #users FROM [identity].AppUser WHERE LEFT(UserName,LEN(@prefix)+1)=@prefix+N'_';
SELECT Id INTO #attempts FROM scheduling.BookingAttempt WHERE AppUserId IN (SELECT Id FROM #users);
SELECT DISTINCT SessionQuotaId INTO #quotas FROM scheduling.Reservation WHERE BookingAttemptId IN (SELECT Id FROM #attempts);
IF EXISTS(SELECT 1 FROM scheduling.Appointment a JOIN scheduling.Reservation r ON r.Id=a.ReservationId WHERE r.BookingAttemptId IN (SELECT Id FROM #attempts)) THROW 50000,'Unexpected appointment: do not reset',1;
DELETE FROM shared.AuditLog WHERE OperationId IN (SELECT Id FROM workflow.Operation WHERE BookingAttemptId IN (SELECT Id FROM #attempts));
DELETE FROM shared.ApiIdempotencyRecord WHERE CallerScope IN (SELECT N'AppUser:'+LOWER(CONVERT(nvarchar(36),Id)) FROM #users);
DELETE FROM workflow.Operation WHERE BookingAttemptId IN (SELECT Id FROM #attempts);
DELETE FROM scheduling.ActiveBookingClaim WHERE ReservationId IN (SELECT Id FROM scheduling.Reservation WHERE BookingAttemptId IN (SELECT Id FROM #attempts));
DELETE FROM scheduling.Reservation WHERE BookingAttemptId IN (SELECT Id FROM #attempts);
DELETE FROM scheduling.BookingAttempt WHERE Id IN (SELECT Id FROM #attempts);
UPDATE q SET HeldCount=(SELECT COUNT(*) FROM scheduling.Reservation r WHERE r.SessionQuotaId=q.Id AND r.Status=N'Held')
FROM scheduling.DoctorDayQuota q WHERE q.Id IN (SELECT SessionQuotaId FROM #quotas);
COMMIT;
"@
# Only the previous case's synthetic holds are removed; never reset during timed load.
Sql $reset | Out-Null
$sessions=$pool.sessions
$url="http://127.0.0.1:$($ctx.proxyPort)"
$caseActors=@($pool.actors|Select-Object -First ($Rate*$Seconds+1)|ForEach-Object -Parallel {
  $a=$_; $ss=$using:sessions; $idx=[int]$a.index-1
  $s=$ss[$(if($using:Mode -eq 'contention'){0}else{$idx%$ss.Count})]
  $headers=@{Host='patient.w5-02.test';Authorization="Bearer $($a.accessToken)";'Cf-Connecting-Ip'=$a.clientIp;'Idempotency-Key'="$using:RunId-attempt-$idx"}
  $body=@{patientId=$a.patientId;serviceDate=$s.serviceDate}|ConvertTo-Json -Compress
  $attempt=Invoke-RestMethod -Uri "$using:url/api/scheduling/patient/booking-attempts" -Method Post -Headers $headers -ContentType application/json -Body $body
  if(-not $attempt.bookingAttemptId){throw "No attempt for actor $idx"}
  $a|Add-Member -NotePropertyName bookingAttemptId -NotePropertyValue $attempt.bookingAttemptId -Force
  $a
} -ThrottleLimit 8 |Sort-Object index)
if($caseActors.Count -ne $Rate*$Seconds+1){throw 'Incomplete case fixture'}
@{actors=$caseActors;sessions=$sessions}|ConvertTo-Json -Depth 6 -Compress|Set-Content "$root/private/case.json" -Encoding utf8NoBOM
$before=Snapshot
docker run --rm --network sh-w5-02_backend --memory 512m -e K6_NO_USAGE_REPORT=true -e "MODE=$Mode" -e "RATE=$Rate" -e "SECONDS=$Seconds" -e "RUN_ID=$RunId" -e FIXTURE=/fixtures/case.json --mount "type=bind,source=$PWD/backend/tests/Scheduling.LoadTests,target=/scripts,readonly" --mount "type=bind,source=$root/private,target=/fixtures,readonly" --mount "type=bind,source=$root/results,target=/results" grafana/k6:2.4.0 run --quiet /scripts/booking.js
$k6Exit=$LASTEXITCODE
$after=Snapshot
if($before.start -ne $after.start){throw 'SQL restarted: counter delta invalid'}
$invariants=Sql @"
SET NOCOUNT ON;
SELECT 'badCounters|'+CONVERT(varchar(20),COUNT(*)) FROM scheduling.DoctorDayQuota WHERE HeldCount<0 OR AdmittedCount<0 OR LockedCancelledCount<0 OR HeldCount+AdmittedCount+LockedCancelledCount>Capacity;
SELECT 'claimsOverCapacity|'+CONVERT(varchar(20),COUNT(*)) FROM scheduling.DoctorDayQuota q WHERE (SELECT COUNT(*) FROM scheduling.ActiveBookingClaim c WHERE c.SessionQuotaId=q.Id AND c.IsActive=1)>q.Capacity;
SELECT 'heldCountMismatch|'+CONVERT(varchar(20),COUNT(*)) FROM scheduling.DoctorDayQuota q WHERE q.HeldCount<>(SELECT COUNT(*) FROM scheduling.Reservation r WHERE r.SessionQuotaId=q.Id AND r.Status=N'Held');
SELECT 'duplicateClaims|'+CONVERT(varchar(20),COUNT(*)) FROM (SELECT DoctorId,ServiceDate,PatientId FROM scheduling.ActiveBookingClaim WHERE IsActive=1 GROUP BY DoctorId,ServiceDate,PatientId HAVING COUNT(*)>1) d;
SELECT 'duplicateAppointments|'+CONVERT(varchar(20),COUNT(*)) FROM (SELECT SessionQuotaId,PatientId FROM scheduling.Appointment WHERE Status<>N'Cancelled' GROUP BY SessionQuotaId,PatientId HAVING COUNT(*)>1) d;
SELECT 'fixtureActiveClaims|'+CONVERT(varchar(20),COUNT(*)) FROM scheduling.ActiveBookingClaim c JOIN scheduling.Reservation r ON r.Id=c.ReservationId JOIN [identity].AppUser u ON u.Id=r.AppUserId WHERE c.IsActive=1 AND LEFT(u.UserName,LEN(N'$prefix')+1)=N'$prefix'+N'_';
"@
$inv=@{};foreach($row in $invariants){$p=$row.Split('|',2);$inv[$p[0]]=[int]$p[1]}
$summary=Get-Content "$root/results/$RunId.json" -Raw|ConvertFrom-Json
$replicas=@{}; foreach($api in @('sh-w5-02-api-1','sh-w5-02-api-2')){
  $replicas[$api]=@(docker logs $api 2>&1|Select-String "Request starting.*loadRun=$RunId(?:\s|$)").Count
}
$evidence=[ordered]@{runId=$RunId;k6Exit=$k6Exit;sqlStartTime=$before.start;deadlocksBefore=[long]$before.deadlocks;deadlocksAfter=[long]$after.deadlocks;deadlocksDelta=([long]$after.deadlocks-[long]$before.deadlocks);invariants=$inv;replicaHoldRequests=$replicas}
$evidence|ConvertTo-Json -Depth 5|Set-Content "$root/results/$RunId-sql.json" -Encoding utf8NoBOM
$evidence|ConvertTo-Json -Depth 5
if($k6Exit -ne 0 -or ($summary.holdRequests -lt $Rate*$Seconds -or $summary.holdRequests -gt $Rate*$Seconds+1) -or $summary.unexpectedResponses -ne 0){throw 'k6 failed or missing/unexpected responses'}
foreach($key in @('badCounters','claimsOverCapacity','heldCountMismatch','duplicateClaims','duplicateAppointments')){if($inv[$key] -ne 0){throw "Invariant failed: $key"}}
if($inv.fixtureActiveClaims -ne $summary.status.held201){throw 'Claim count differs from successful holds'}
if(($replicas.Values|Measure-Object -Sum).Sum -ne $summary.holdRequests -or ($Rate*$Seconds -gt 1 -and ($replicas.Values|Measure-Object -Minimum).Minimum -eq 0)){throw 'Replica request count mismatch'}

$expectedHeld=if($Mode -eq 'contention'){[Math]::Min($summary.holdRequests,$sessions[0].capacity)}else{$summary.holdRequests}
if($summary.status.held201 -ne $expectedHeld -or $summary.status.full409 -ne $summary.holdRequests-$expectedHeld){throw 'Wrong held/Full counts for fixture capacity'}

```

Chạy smoke trước, rồi tám case tuần tự (helper trả lỗi ngay khi threshold/bất biến/counter không hợp lệ):

```powershell
& "$root/run-case.ps1" -RunId smoke -Rate 1 -Seconds 1
foreach($mode in @('normal','contention')) {
  foreach($rate in @(5,10,20)) {
    & "$root/run-case.ps1" -Mode $mode -Rate $rate -Seconds 30 -RunId "$mode-$rate"
    if(-not $?){throw 'Load case failed; inspect evidence before reset'}
  }
}
foreach($mode in @('normal','contention')) {
  & "$root/run-case.ps1" -Mode $mode -Rate 100 -Seconds 5 -RunId "$mode-100"
  if(-not $?){throw 'Burst case failed'}
}
```

`results/<runId>.json` chứa metrics tổng hợp; `<runId>-sql.json` chứa counter trước/sau,
`sqlserver_start_time`, SQL invariants và số request mỗi replica. Không chứa token/password/body.
Nếu SQL restart hoặc thiếu counter, helper dừng thay vì suy ra zero deadlock. DMV `cntr_value`
của counter này là giá trị tích lũy: lấy **after − before**, không lấy trực tiếp làm số deadlock/giây.
Các invariant trả số vi phạm: cả năm phải bằng 0; `fixtureActiveClaims` phải bằng số hold 201.
Không có Appointment trong phép đo hold-only; truy vấn duplicate Appointment vẫn chạy nhưng không kiểm chứng
luồng thanh toán/xác nhận lịch. Không dùng số liệu này để kết luận các luồng đó pass.

Thu thập health và limits trước khi dừng riêng stack. Nếu cần tạm giữ dữ liệu để điều tra:

```powershell
docker @dc ps
docker stats --no-stream
docker stop --time 60 sh-w5-02-nginx
docker @dc stop --timeout 60 api worker redis sqlserver
```

Khi chạy lại sau stop, dùng volume và env cũ: up SQL/Redis, up API/worker bằng đúng override
rồi start Nginx. Không register lại pool cũ; nếu JWT hết hạn, login lại từng username trong pool
và cập nhật token riêng tư trước khi gọi helper.

## Dọn sau khi đo

Sau khi lưu metrics và kiểm xong bất biến, xóa stack tạm `sh-w5-02` cùng volume SQL của phép đo.
Gỡ Nginx riêng trước để Compose dọn được network. Các lệnh dưới chỉ nhắm stack đã dựng ở trên;
không dùng cho stack Dev khác, Staging hoặc Production. Giữ `$root/results` làm evidence;
xóa env và fixture riêng tư chứa password/JWT sau khi dọn stack thành công.

```powershell
$ErrorActionPreference='Stop'
$root=Join-Path $env:TEMP 'smart-healthcare-w5-02'
$envFile=Join-Path $env:TEMP 'smart-healthcare-w5-02.env'

docker rm -f sh-w5-02-nginx
if($LASTEXITCODE){throw 'Nginx cleanup failed'}
docker compose --env-file $envFile -p sh-w5-02 -f compose.yaml -f compose.dev.yaml down -v
if($LASTEXITCODE){throw 'Stack cleanup failed; keep env for recovery'}

foreach($file in @($envFile,"$root/private/context.json","$root/private/sessions.json","$root/private/case.json")){
  if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file -Force}
}
```

Lần đo mới tạo lại volume, env và pool token theo hướng dẫn từ đầu.

## Đọc số liệu

`holdRequestsPerSecond` là số hold thực / thời gian executor hoàn tất, gồm grace nếu request chậm;
`targetHoldsPerSecond` là tốc độ lên lịch. `droppedIterations` phải 0. Rate không phải số người dùng đồng thời.
Trend tính theo `response.timings.duration` của k6 qua Nginx, không gồm register/login/create-attempt;
chưa bao gồm browser/TLS/Cloudflare. Chỉ là phép đo ngắn local đã warm up, không phải sức chứa production
hay soak test. Contention chỉ có 30 mẫu 201/case; p99 riêng 201 nhạy với mẫu ít.

Tài liệu chính thức: [constant-arrival-rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/),
[custom summary](https://grafana.com/docs/k6/latest/results-output/end-of-test/custom-summary/),
[SQL performance counters](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-objects/sys-dm-os-performance-counters-transact-sql?view=sql-server-ver17).




## Kết quả local 06/12/2026

| Mode | Target/s × giây | Hold | req/s thực | p95 / p99 ms (all) | p95 / p99 ms (201) | 201 | 409 Full (%) | 429 / 5xx | Deadlock | API1 / API2 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| normal | 5 × 30 | 151 | 5.03 | 26.70 / 30.16 | 26.70 / 30.16 | 151 | 0 (0.00%) | 0 / 0 | 0 | 75 / 76 |
| normal | 10 × 30 | 300 | 10.00 | 25.67 / 28.78 | 25.67 / 28.78 | 300 | 0 (0.00%) | 0 / 0 | 0 | 150 / 150 |
| normal | 20 × 30 | 600 | 20.00 | 25.23 / 28.91 | 25.23 / 28.91 | 600 | 0 (0.00%) | 0 / 0 | 0 | 300 / 300 |
| normal | 100 × 5 | 500 | 99.73 | 33.87 / 36.43 | 33.87 / 36.43 | 500 | 0 (0.00%) | 0 / 0 | 0 | 250 / 250 |
| contention | 5 × 30 | 151 | 5.03 | 23.03 / 35.17 | 29.22 / 58.28 | 30 | 121 (80.13%) | 0 / 0 | 0 | 75 / 76 |
| contention | 10 × 30 | 300 | 10.00 | 22.42 / 24.38 | 24.44 / 25.53 | 30 | 270 (90.00%) | 0 / 0 | 0 | 150 / 150 |
| contention | 20 × 30 | 601 | 20.02 | 23.30 / 27.37 | 29.38 / 30.44 | 30 | 571 (95.01%) | 0 / 0 | 0 | 301 / 300 |
| contention | 100 × 5 | 500 | 85.32 | 962.52 / 978.64 | 319.13 / 332.08 | 30 | 470 (94.00%) | 0 / 0 | 0 | 250 / 250 |

Máy: AMD Ryzen 7 7735HS, 8 core/16 logical CPU, RAM host 16.37 GB (15.24 GiB).
Docker Desktop Linux Engine 29.9.3, Compose v5.7.0, cấp 16 CPU/7.92 GB (7.38 GiB).
Limits: SQL 3 GiB (MSSQL_MEMORY_LIMIT_MB=2560), API 768 MiB ×2, Worker 384 MiB,
Redis/Nginx 128 MiB mỗi container, k6 512 MiB. SQL Server 2022 CU27 Developer 16.0.4295.3,
Redis 7.4.12-alpine, Nginx 1.28.0-alpine3.21. Không có tải nghiệp vụ khác trên instance đo.

Source API/Worker `31501d74331d2095d8d86f2d5ee012300a1c3314`; hai API healthy cùng image ID
`sha256:ba8a5f9b9eb69d8fbabcdd806a48678ad141592b1c786451ba08d9ca1166ddb5`.
k6 2.4.0, image digest `sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276`.
Các lượt chạy 06/12/2026 GMT+7, đã smoke/warm up trước. Counter deadlock trước/sau từng lượt là 0/0;
SQL start time không đổi. Cả năm invariant bằng 0 ở cả tám lượt, claim fixture bằng số 201;
không dropped iteration, 202, unexpected response hoặc fixture exhaustion. Sáu case 30 giây và hai burst 5 giây
đều k6 exit 0. Burst contention mất khoảng 5.86 giây kể cả hoàn tất request nên throughput thực 85.32/s,
không tuyên bố duy trì được 100/s. Chưa đo dài hạn, chưa tìm điểm bão hòa hoặc chốt SLO.

Kiểm script: smoke 1 hold/s ×1 giây qua cả hai replica pass (2 hold ở ranh giới thời lượng);
MODE không hợp lệ, pool thiếu và quota phân bố không đủ đều bị chặn ở init (exit 107).
Negative control JWT sai trả 401, `unexpected_responses` tăng và threshold fail (exit 99).
Cả 5 block PowerShell trong README parse được bằng PowerShell 7. Không chạy suite .NET để kiểm file JS;
đây là HTTP/SQL load test thực, không phải UI/E2E hoặc thanh toán.
