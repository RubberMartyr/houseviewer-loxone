<?php

$index = file_get_contents(__DIR__ . "/index.html");
if ($index === false) {
    http_response_code(500);
    echo "HouseViewer Loxone interface has not been built.";
    exit;
}

$config = json_encode(
    [
        "projectId" => "fixture-house",
        "gatewayUrl" => "proxy.php?path=",
        "bridgeUrl" => "proxy.php?path=",
    ],
    JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
);
$script = "<script>window.HOUSEVIEWER_LOXONE_SETUP = $config;</script>";
$headEnd = stripos($index, "</head>");
if ($headEnd === false) {
    http_response_code(500);
    echo "HouseViewer Loxone interface is invalid.";
    exit;
}

header("Content-Type: text/html; charset=utf-8");
header("Cache-Control: no-store");
echo substr_replace($index, $script, $headEnd, 0);
