#Requires -Version 7
# Test giai đoạn 2 (QA-06): dựng toàn bộ hệ thống trong docker compose dev (SQL, Redis, API x2, worker) rồi chạy test.
#   pwsh scripts/test-full.ps1            chạy, in bảng kết quả, cuối lượt dừng stack (giữ volume và bản chụp DB)
#   pwsh scripts/test-full.ps1 -KeepStack giữ stack chạy để xem log khi có lỗi
#   pwsh scripts/test-full.ps1 -Fresh     bỏ bản chụp, dựng lại từ đầu (migrate từ số 0, seed)
#   pwsh scripts/test-full.ps1 -Reset     xóa hẳn stack, volume, bản chụp và file env tạm rồi thoát
#   pwsh scripts/test-full.ps1 -WithDotnetTest  chạy thêm toàn bộ dotnet test trong container (mặc định bỏ, Jenkins đã chạy;
#                                         bật khi có migration, nâng package/.NET, hoặc Jenkins không chạy được, QA-06)
# Stack riêng tên sh-fulltest, không đọc .env.* và không đụng stack dev đang chạy.
# Dùng lại: lượt dựng mới chụp DB ứng dụng (sau seed) và DB test (sau migrate); lượt sau khôi phục bản chụp,
# chạy lại seed (chỉ thêm dòng thiếu, vd ngày trực mới). Dựng lại khi migration/seed/compose/init SQL đổi.
param([switch]$KeepStack, [switch]$Fresh, [switch]$Reset, [switch]$WithDotnetTest)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$PSNativeCommandUseErrorActionPreference = $false
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$started = Get-Date

$project = 'sh-fulltest'
$testDb = 'SmartHealthcare_Test_Docker'
$appDb = 'SmartHealthcare'
$sdkImage = 'mcr.microsoft.com/dotnet/sdk:10.0.404'
# Id cố định trong SeedConstants (IdentityPatients.Application/Common).
$doctorId = '55555555-5555-5555-5555-555555550002'   # bacsi02, phòng PK01
$roomId = '33333333-3333-3333-3333-333333330011'
$patients = '77777777-7777-7777-7777-777777770001', '77777777-7777-7777-7777-777777770002'
$tmp = [IO.Path]::GetTempPath()
$envFile = Join-Path $tmp "$project.env"
$fingerprintFile = Join-Path $tmp "$project.fingerprint"
$dc = @('compose', '--env-file', $envFile, '-p', $project, '-f', 'compose.yaml', '-f', 'compose.dev.yaml')

# Chốt chặn: một lượt mỗi lúc trên máy (mutex hệ điều hành, tự nhả khi tiến trình thoát) và không đè stack đang chạy.
$mutex = [Threading.Mutex]::new($false, "Global\SmartHealthcare-$project")
try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { Write-Host "Đang có lượt giai đoạn 2 khác chạy trên máy này; chờ lượt đó xong rồi chạy lại."; exit 2 }
if ($Reset) {
    docker compose -p $project down -v --remove-orphans 2>$null | Out-Null
    Remove-Item $envFile, $fingerprintFile -ErrorAction SilentlyContinue
    Write-Host "Đã xóa stack $project, volume, bản chụp DB và file env tạm."
    exit 0
}
if (docker ps -q --filter "label=com.docker.compose.project=$project") {
    Write-Host "Stack $project đang chạy (lượt khác, hoặc giữ lại bằng -KeepStack). Không xóa gì."
    Write-Host "Xem xong thì dừng: docker compose -p $project stop   (hoặc xóa hẳn: pwsh scripts/test-full.ps1 -Reset)"
    exit 2
}

# Dấu vân tay những thứ quyết định nội dung DB sau migrate + seed; khác lúc chụp thì dựng lại.
function Get-Fingerprint {
    $files = Get-ChildItem backend/src -Recurse -File |
        Where-Object { $_.FullName -notmatch '\\(bin|obj)\\' -and $_.FullName -match '\\Migrations\\|\\Seed\\|Seed[^\\]*\.cs$' }
    $files += Get-Item compose.yaml, compose.dev.yaml
    $files += Get-ChildItem infrastructure/sqlserver -Recurse -File
    $lines = $files | ForEach-Object { "$([IO.Path]::GetRelativePath($root, $_.FullName))|$((Get-FileHash $_.FullName -Algorithm SHA256).Hash)" } | Sort-Object
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($lines -join "`n")))
}
$fingerprint = Get-Fingerprint
$volumeExists = [bool](docker volume ls -q --filter "name=^${project}_sqlserver-data$")
$reuse = -not $Fresh -and $volumeExists -and (Test-Path $envFile) -and (Test-Path $fingerprintFile) -and
    ((Get-Content $fingerprintFile -Raw).Trim() -eq $fingerprint)

function New-Secret { 'Aa1!' + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)) }
if (-not $reuse) {
    # Dựng mới: secret sinh ngẫu nhiên; giữ trong file env tạm để lượt sau mở lại đúng volume (mật khẩu SA gắn với volume).
    $jwt = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48))
    $sa = New-Secret; $appPassword = New-Secret; $seedPassword = New-Secret
    @"
MSSQL_PID=Developer
MSSQL_SA_PASSWORD=$sa
SQL_APP_LOGIN=sh_fulltest
SQL_APP_PASSWORD=$appPassword
APP_DB_CONNECTION=Server=sqlserver;Database=$appDb;User Id=sh_fulltest;Password=$appPassword;TrustServerCertificate=True
MIGRATION_DB_CONNECTION=Server=sqlserver;Database=$appDb;User Id=sa;Password=$sa;TrustServerCertificate=True
JWT_SIGNING_KEY=$jwt
SEED_DEFAULT_PASSWORD=$seedPassword
APP_ENVIRONMENT=Development
API_IMAGE=smart-healthcare/api:fulltest
WORKER_IMAGE=smart-healthcare/worker:fulltest
API_REPLICAS=2
API_HOST_PORT=0
SQL_HOST_PORT=0
EMAIL_ENABLED=false
"@ | Set-Content $envFile -Encoding utf8NoBOM
}
$envValues = @{}
Get-Content $envFile | ForEach-Object { $k, $v = $_ -split '=', 2; $envValues[$k] = $v }
$sa = $envValues.MSSQL_SA_PASSWORD; $seedPassword = $envValues.SEED_DEFAULT_PASSWORD
# Secret đi qua biến môi trường của tiến trình, không nằm trên dòng lệnh docker.
$env:SQLCMDPASSWORD = $sa
$env:ConnectionStrings__SmartHealthcareTest = "Server=sqlserver;Database=$testDb;User Id=sa;Password=$sa;TrustServerCertificate=True"

$results = [Collections.Generic.List[object]]::new()
function Add-Result([string]$Name, [bool]$Passed, [string]$Detail) {
    $results.Add([pscustomobject]@{ 'Kiểm tra' = $Name; 'Kết quả' = $(if ($Passed) { 'PASS' } else { 'FAIL' }); 'Chi tiết' = $Detail })
    Write-Host ("[{0}] {1}: {2}" -f $(if ($Passed) { 'PASS' } else { 'FAIL' }), $Name, $Detail)
}
function Invoke-Docker { docker @args; if ($LASTEXITCODE) { throw "docker $($args -join ' ') lỗi (exit $LASTEXITCODE)" } }
function Invoke-Sql([string]$Database, [string]$Query) {
    $out = docker @dc exec -T -e SQLCMDPASSWORD sqlserver /opt/mssql-tools18/bin/sqlcmd -C -b -S localhost -U sa -d $Database -h -1 -W -Q "SET NOCOUNT ON; $Query"
    if ($LASTEXITCODE) { throw "sqlcmd lỗi: $Query" }
    ($out | Where-Object { $_ -ne '' }) -join "`n"
}
function Invoke-Api([string]$Base, [string]$Method, [string]$Path, $Body, [string]$Token, [string]$Key) {
    $headers = @{}
    if ($Token) { $headers.Authorization = "Bearer $Token" }
    if ($Key) { $headers['Idempotency-Key'] = $Key }
    $response = Invoke-WebRequest -Uri "$Base$Path" -Method $Method -Headers $headers -ContentType 'application/json' `
        -Body $(if ($null -ne $Body) { $Body | ConvertTo-Json -Compress } else { $null }) -SkipHttpErrorCheck -TimeoutSec 60
    [pscustomobject]@{ Status = [int]$response.StatusCode; Json = $(try { $response.Content | ConvertFrom-Json } catch { $null }); Raw = $response.Content }
}
function Get-Token([string]$Base, [string]$Channel, [string]$User) {
    $login = Invoke-Api $Base Post "/auth/$Channel/login" @{ userName = $User; password = $seedPassword }
    if ($login.Status -ne 200) { throw "Đăng nhập $User qua kênh $Channel trả $($login.Status)" }
    $login.Json.accessToken
}

function Get-BackupPath([string]$Database) { "/var/opt/mssql/data/$project-$Database.bak" }
function Restore-Snapshot([string]$Database) {
    Invoke-Sql 'master' ("ALTER DATABASE [$Database] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; " +
        "RESTORE DATABASE [$Database] FROM DISK = N'$(Get-BackupPath $Database)' WITH REPLACE; ALTER DATABASE [$Database] SET MULTI_USER;") | Out-Null
}
# Tự gọi route healthcheck của từng replica mỗi giây; healthcheck của Docker chạy mỗi 30 giây nên đợi nó chậm hơn nhiều.
function Wait-ApiReady {
    $bases = 1, 2 | ForEach-Object { 'http://' + ((docker @dc port --index $_ api 8080) -replace '0\.0\.0\.0', '127.0.0.1') }
    $probe = '/api/scheduling/public/display?roomId=00000000-0000-0000-0000-000000000001'
    $deadline = (Get-Date).AddMinutes(4)
    do {
        $ready = @($bases | Where-Object {
            try { (Invoke-WebRequest -Uri "$_$probe" -SkipHttpErrorCheck -TimeoutSec 5).StatusCode -eq 200 } catch { $false } })
        if ($ready.Count -eq 2) { return $bases }
        Start-Sleep -Seconds 1
    } until ((Get-Date) -gt $deadline)
    throw "API chưa sẵn sàng sau 4 phút: $($ready.Count)/2 replica trả 200"
}
# Đo thời gian từng bước: Step 'tên' kết thúc bước trước và bắt đầu bước mới; Step '' kết thúc bước cuối.
$timings = [Collections.Generic.List[object]]::new(); $stepName = ''; $stepAt = Get-Date
function Step([string]$Name) {
    $now = Get-Date
    if ($script:stepName) { $script:timings.Add([pscustomobject]@{ 'Bước' = $script:stepName; 'Giây' = [math]::Round(($now - $script:stepAt).TotalSeconds, 1) }) }
    $script:stepName = $Name; $script:stepAt = $now
    if ($Name) { Write-Host "== $Name" }
}

$exitCode = 1
try {
    Step 'Build image api, worker, migrator'
    Invoke-Docker @dc build api worker migrator

    if ($reuse) {
        Step 'Dùng lại stack: bật SQL, khôi phục bản chụp DB ứng dụng và DB test'
        Invoke-Docker @dc up -d --wait sqlserver redis
        try { Restore-Snapshot $appDb; Restore-Snapshot $testDb }
        catch { Write-Host "Không khôi phục được bản chụp ($($_.Exception.Message)); dựng lại từ đầu."; $reuse = $false }
    }
    if (-not $reuse) {
        Step 'Dựng mới: xóa stack cũ của script này (kể cả volume), migrate từ số 0'
        Remove-Item $fingerprintFile -ErrorAction SilentlyContinue
        docker @dc down -v --remove-orphans 2>$null | Out-Null
    }

    Step 'Dựng SQL, Redis, migrate DB ứng dụng, chạy API x2 và worker'
    Invoke-Docker @dc up -d api worker
    Step 'Chờ hai API trả lời'
    $bases = Wait-ApiReady

    # Seed chỉ thêm dòng còn thiếu: lượt dùng lại chạy lại để có ngày trực mới tính từ hôm nay.
    Step 'Seed dữ liệu giả lập'
    Invoke-Docker @dc run --rm --no-deps api seed
    if (-not $reuse) {
        Step "Migrate DB test $testDb"
        Invoke-Docker @dc run --rm --no-deps -e "MIGRATION_CONNECTION=$env:ConnectionStrings__SmartHealthcareTest" migrator
        Step 'Chụp DB ứng dụng (sau seed) và DB test (sau migrate) cho lượt sau'
        foreach ($db in $appDb, $testDb) { Invoke-Sql 'master' "BACKUP DATABASE [$db] TO DISK = N'$(Get-BackupPath $db)' WITH INIT, FORMAT" | Out-Null }
        Set-Content $fingerprintFile $fingerprint -NoNewline
    }

    # ---- (a) Toàn bộ test .NET trong container SDK: chỉ khi -WithDotnetTest (Jenkins stage Test đã chạy trước deploy).
    if ($WithDotnetTest) {
        Step 'dotnet test SmartHealthcare.slnx (container SDK)'
        $testLog = Join-Path ([IO.Path]::GetTempPath()) "$project-dotnet-test.log"
        # Chép source vào container (bỏ bin/obj của Windows) để restore Linux không ghi đè obj trên máy.
        docker run --rm --network "${project}_backend" -e ConnectionStrings__SmartHealthcareTest -e DOTNET_NOLOGO=1 `
            -v "${root}/backend:/src:ro" -v smart-healthcare-nuget-cache:/root/.nuget/packages $sdkImage `
            bash -c 'mkdir /w && tar -C /src --exclude=bin --exclude=obj -cf - . | tar -C /w -xf - && cd /w && dotnet test SmartHealthcare.slnx -c Release' 2>&1 |
            Tee-Object -FilePath $testLog | Out-Host
        $testExit = $LASTEXITCODE
        $log = Get-Content $testLog -Raw
        $skipped = ([regex]::Matches($log, 'skipped:\s*(\d+)') | ForEach-Object { [int]$_.Groups[1].Value } | Measure-Object -Sum).Sum
        Add-Result 'dotnet test toàn bộ' ($testExit -eq 0) "exit $testExit, log $testLog"
        Add-Result 'Không test nào bị bỏ qua' ($skipped -eq 0) "skipped $skipped"
    }

    # ---- (b) Kịch bản API qua hai replica (gọi thẳng cổng loopback của từng replica).
    Step 'Kịch bản API qua hai replica'
    Write-Host "Replica 1 $($bases[0]), replica 2 $($bases[1])"

    # 1. Đăng nhập hai kênh; sai kênh trả 401.
    $staffOk = (Invoke-Api $bases[0] Post '/auth/staff/login' @{ userName = 'letan01'; password = $seedPassword }).Status
    $patientOk = (Invoke-Api $bases[1] Post '/auth/patient/login' @{ userName = 'patient01'; password = $seedPassword }).Status
    $patientOnStaff = (Invoke-Api $bases[0] Post '/auth/staff/login' @{ userName = 'patient01'; password = $seedPassword }).Status
    $staffOnPatient = (Invoke-Api $bases[1] Post '/auth/patient/login' @{ userName = 'letan01'; password = $seedPassword }).Status
    Add-Result '1. Đăng nhập hai kênh' ($staffOk -eq 200 -and $patientOk -eq 200 -and $patientOnStaff -eq 401 -and $staffOnPatient -eq 401) `
        "nhân viên $staffOk, bệnh nhân $patientOk, bệnh nhân vào kênh nhân viên $patientOnStaff, nhân viên vào kênh bệnh nhân $staffOnPatient"

    # 2. Hai replica cùng đăng ký tại quầy cho suất cuối của bacsi02 hôm nay: đúng một bên thắng; gửi lại cùng key ra cùng kết quả.
    $reception = Get-Token $bases[0] 'staff' 'letan01'
    $today = Invoke-Sql 'SmartHealthcare' "SELECT CONVERT(char(10), CAST(SYSUTCDATETIME() AT TIME ZONE 'UTC' AT TIME ZONE 'SE Asia Standard Time' AS date), 23)"
    $quotaFilter = "DoctorId = '$doctorId' AND ServiceDate = '$today'"
    if ((Invoke-Sql 'SmartHealthcare' "SELECT COUNT(*) FROM scheduling.DoctorDayQuota WHERE $quotaFilter") -ne '1') { throw "Seed không mở ngày trực $today cho bacsi02" }
    # Giờ chốt đặt (09:30) và hạn check-in dời sang sau giờ chạy để kịch bản không phụ thuộc lúc chạy; chỉ trên DB tạm.
    Invoke-Sql 'SmartHealthcare' ("UPDATE scheduling.DoctorDayQuota SET AdmittedCount = Capacity - HeldCount - LockedCancelledCount - 1, " +
        "BookingCutoffTimeUtc = DATEADD(hour, 1, SYSUTCDATETIME()), CheckInDeadlineUtc = DATEADD(hour, 1, SYSUTCDATETIME()) WHERE $quotaFilter") | Out-Null
    $keys = 1, 2 | ForEach-Object { "fulltest-walkin-$_-" + [guid]::NewGuid().ToString('N') }
    $jobs = 0, 1 | ForEach-Object {
        $i = $_
        Start-ThreadJob -ArgumentList $i, $bases[$i], $patients[$i], $reception, $keys[$i], $doctorId -ScriptBlock {
            param($index, $base, $patient, $token, $key, $doctor)
            $r = Invoke-WebRequest -Uri "$base/api/scheduling/staff/walk-in" -Method Post -SkipHttpErrorCheck -TimeoutSec 60 `
                -Headers @{ Authorization = "Bearer $token"; 'Idempotency-Key' = $key } -ContentType 'application/json' `
                -Body (@{ patientId = $patient; doctorId = $doctor } | ConvertTo-Json -Compress)
            [pscustomobject]@{ Index = $index; Status = [int]$r.StatusCode; Raw = $r.Content }
        }
    }
    # Receive-Job trả theo thứ tự job xong trước; xếp lại theo thứ tự gửi để $walkIns[i] khớp $keys[i].
    $walkIns = @($jobs | Receive-Job -Wait -AutoRemoveJob | Sort-Object Index)
    $winners = @(0, 1 | Where-Object { $walkIns[$_].Status -eq 201 })
    $quota = Invoke-Sql 'SmartHealthcare' "SELECT CONCAT(HeldCount + AdmittedCount + LockedCancelledCount, '/', Capacity) FROM scheduling.DoctorDayQuota WHERE $quotaFilter"
    $full = $quota -match '^(\d+)/\1$'
    Add-Result '2a. Tranh suất cuối qua hai replica' ($winners.Count -eq 1 -and ($walkIns.Status -contains 409) -and $full) `
        "status $($walkIns[0].Status) và $($walkIns[1].Status), suất đã dùng $quota"
    if ($winners.Count -eq 1) {
        $w = $winners[0]
        $replay = Invoke-Api $bases[1 - $w] Post '/api/scheduling/staff/walk-in' @{ patientId = $patients[$w]; doctorId = $doctorId } $reception $keys[$w]
        Add-Result '2b. Gửi lại cùng Idempotency-Key sang replica kia' ($replay.Status -eq 201 -and $replay.Raw -eq $walkIns[$w].Raw) `
            "status $($replay.Status), body $(if ($replay.Raw -eq $walkIns[$w].Raw) { 'giống' } else { 'khác' }) lần đầu"
    }

    # 3. Thu tiền mặt tại quầy (trong lượt đăng ký) sinh Outbox; worker phát hết, không DeadLetter.
    $deadline = (Get-Date).AddSeconds(90)
    do {
        Start-Sleep -Seconds 3
        $outbox = Invoke-Sql 'SmartHealthcare' "SELECT CONCAT(COUNT(*), '|', SUM(CASE WHEN Status = 'Published' THEN 1 ELSE 0 END), '|', SUM(CASE WHEN Status = 'DeadLetter' THEN 1 ELSE 0 END)) FROM shared.OutboxMessage"
        $total, $published, $dead = $outbox -split '\|' | ForEach-Object { [int]$_ }
    } until (($total -gt 0 -and $published -eq $total) -or $dead -gt 0 -or (Get-Date) -gt $deadline)
    $types = Invoke-Sql 'SmartHealthcare' "SELECT STRING_AGG(EventType, ',') FROM (SELECT DISTINCT EventType FROM shared.OutboxMessage) t"
    Add-Result '3. Thu tiền mặt rồi worker phát Outbox' ($total -gt 0 -and $published -eq $total -and $dead -eq 0) `
        "$published/$total Published, $dead DeadLetter, sự kiện: $types"

    # 4. Bác sĩ phòng PK01 gọi số: nhận đúng vé vừa đăng ký.
    $doctor = Get-Token $bases[1] 'staff' 'bacsi02'
    $call = Invoke-Api $bases[1] Post "/api/scheduling/staff/rooms/$roomId/call-next" @{} $doctor
    Add-Result '4. Gọi số trong hàng đợi' ($call.Status -eq 200 -and $call.Json.queueTicketId) "status $($call.Status), vé $($call.Json.ticketNumber) $(if ($call.Raw -match '"code":"([^"]+)"') { $Matches[1] })"

    $exitCode = if ($results.'Kết quả' -contains 'FAIL') { 1 } else { 0 }
}
catch {
    Add-Result 'Chạy script' $false $_.Exception.Message
    $exitCode = 1
}
finally {
    Step 'Dừng stack'
    # Dừng (không xóa) để trả RAM; volume, bản chụp và file env tạm giữ cho lượt sau.
    if ($KeepStack) { Write-Host "Giữ stack $project chạy; xem log: docker compose -p $project logs api worker; xong thì: docker compose -p $project stop" }
    else {
        # launch_sqlservr.sh của image không chuyển SIGTERM cho sqlservr (docker stop sẽ kill): tắt SQL bằng T-SQL trước.
        docker @dc exec -T -e SQLCMDPASSWORD sqlserver /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -Q 'SHUTDOWN' 2>$null | Out-Null
        docker @dc stop 2>$null | Out-Null
    }
    Remove-Item Env:SQLCMDPASSWORD, Env:ConnectionStrings__SmartHealthcareTest -ErrorAction SilentlyContinue
    $mutex.ReleaseMutex()
    Step ''
}

Write-Host ''
$results | Format-Table -AutoSize -Wrap | Out-Host
$timings | Format-Table -AutoSize | Out-Host
Write-Host ("Chế độ: {0}{1}; thời gian: {2:mm\:ss}" -f $(if ($reuse) { 'dùng lại bản chụp' } else { 'dựng mới' }),
    $(if ($WithDotnetTest) { ', có dotnet test' } else { ', không dotnet test (Jenkins chạy)' }), ((Get-Date) - $started))
Write-Host $(if ($exitCode -eq 0) { 'GIAI ĐOẠN 2: PASS' } else { 'GIAI ĐOẠN 2: FAIL' })
exit $exitCode
