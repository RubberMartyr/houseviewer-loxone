#!/usr/bin/perl
use strict;
use warnings;
use utf8;
use lib (($ENV{LBHOMEDIR} // '/opt/loxberry') . '/libs/perllib');
use LoxBerry::System ();
use JSON::PP ();

my $number = shift @ARGV // '';
die "Invalid Miniserver number.\n" unless $number =~ /\A[1-9][0-9]*\z/ && !@ARGV;

my %miniservers = LoxBerry::System::get_miniservers();
my $server = $miniservers{$number};
die "The selected Miniserver is not configured in LoxBerry.\n" unless $server;

my $result = {
    name => $server->{Name},
    host => $server->{IPAddress},
    port => 0 + ($server->{Port} // 80),
    httpsPort => 0 + ($server->{PortHttps} // 443),
    preferHttps => LoxBerry::System::is_enabled($server->{PreferHttps}) ? JSON::PP::true : JSON::PP::false,
    username => $server->{Admin_RAW},
    password => $server->{Pass_RAW},
};
if (LoxBerry::System::is_enabled($server->{UseCloudDNS}) &&
    defined $server->{CloudURL} && $server->{CloudURL} =~ /\A[0-9A-Fa-f]{12}\z/) {
    $result->{serial} = uc $server->{CloudURL};
}
binmode STDOUT, ':raw';
print JSON::PP->new->utf8->encode($result);
