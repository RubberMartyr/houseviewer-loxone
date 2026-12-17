<?php

$path = $_GET["path"] ?? "";
$method = $_SERVER["REQUEST_METHOD"] ?? "GET";
if (!is_string($path) || strlen($path) > 1024 || !in_array($method, ["GET", "POST", "DELETE"], true)) {
    http_response_code(400);
    header("Content-Type: application/json; charset=utf-8");
    echo json_encode(["error" => "Invalid proxy request."]);
    exit;
}

if ($method === "GET" && $path === "/log") {
    $logFile = "/opt/loxberry/log/plugins/houseviewerloxone/houseviewer-loxone.log";
    header("Content-Type: text/plain; charset=utf-8");
    header("Cache-Control: no-store");
    if (!is_readable($logFile)) {
        http_response_code(404);
        echo "No log file yet: " . $logFile;
        exit;
    }
    $lines = file($logFile, FILE_IGNORE_NEW_LINES) ?: [];
    echo implode("\n", array_slice($lines, -300)) . "\n";
    exit;
}

if ($method !== "GET" && (
    strtolower(trim(explode(";", $_SERVER["CONTENT_TYPE"] ?? "")[0])) !== "application/json" ||
    ($_SERVER["HTTP_SEC_FETCH_SITE"] ?? "") === "cross-site"
)) {
    http_response_code(403);
    header("Content-Type: application/json; charset=utf-8");
    echo json_encode(["error" => "Cross-site or non-JSON requests are not allowed."]);
    exit;
}

$gatewayRoute = preg_match(
    "#\\A/api/(?:pairings|projects/[A-Za-z0-9._~-]+/(?:snapshot|telemetry|telemetry-sources|miniserver-data|mapping(?:/import)?|house|decisions(?:/[A-Za-z0-9._~-]+)?|commands|house/revision|installations/revoke)|bridge/(?:inventory|heartbeat|commands|state))\\z#D",
    $path
) === 1;
$bridgeRoute = in_array($path, ["/pair", "/simulate-switch", "/health"], true)
    || ($method === "GET" && preg_match("#\\A/configuration/[1-9][0-9]*\\z#D", $path) === 1);
if (!$gatewayRoute && !$bridgeRoute) {
    http_response_code(404);
    header("Content-Type: application/json; charset=utf-8");
    echo json_encode(["error" => "This plugin route is not available."]);
    exit;
}

$requestBody = file_get_contents("php://input");
$isHouseUpdate = $gatewayRoute && $method === "POST" && preg_match(
    "#\\A/api/projects/[A-Za-z0-9._~-]+/house\\z#D",
    $path
) === 1;
$isMappingImport = $gatewayRoute && $method === "POST" && preg_match(
    "#\\A/api/projects/[A-Za-z0-9._~-]+/mapping/import\\z#D",
    $path
) === 1;
$maxBodyBytes = ($isHouseUpdate || $isMappingImport) ? 8000000 : 131072;
if ($requestBody === false || strlen($requestBody) > $maxBodyBytes) {
    http_response_code(413);
    header("Content-Type: application/json; charset=utf-8");
    echo json_encode(["error" => ($isHouseUpdate || $isMappingImport) ? "JSON must be no larger than 8 MB." : "Request body is too large."]);
    exit;
}

$headers = ["Accept: application/json"];
if ($gatewayRoute) {
    $headers[] = "X-Demo-Project: fixture-house";
    $headers[] = "X-Demo-Role: owner";
}
$contentType = $_SERVER["CONTENT_TYPE"] ?? "";
if ($contentType === "application/json") {
    $headers[] = "Content-Type: application/json";
}

$baseUrl = $gatewayRoute ? "http://127.0.0.1:5180" : "http://127.0.0.1:5181";
$context = stream_context_create([
    "http" => [
        "method" => $method,
        "header" => implode("\r\n", $headers),
        "content" => $requestBody,
        "ignore_errors" => true,
        "timeout" => 10,
    ],
]);
$response = file_get_contents($baseUrl . $path, false, $context);
$status = 502;
foreach ($http_response_header ?? [] as $responseHeader) {
    if (preg_match("~^HTTP/\\S+\\s+(\\d{3})~", $responseHeader, $matches) === 1) {
        $status = (int)$matches[1];
        break;
    }
}

header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store");
http_response_code($response === false ? 502 : $status);
if ($response === false) {
    error_log("HouseViewer Loxone local service did not respond.");
    echo json_encode(["error" => "The local simulator service is unavailable."]);
    exit;
}

echo $response;
