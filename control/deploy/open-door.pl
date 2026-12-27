#!/usr/bin/perl
# Opens port 443 on this Mac's home address for the control page, and then becomes the page's own account for good.
#
#   open-door.pl ACCOUNT INTERFACE PROGRAM ARGUMENTS...   what launchd starts, as root (install-control.sh writes the job)
#   open-door.pl ACCOUNT                                  only becomes the account, to show that it works on this Mac
#
# Only root may open a port below 1024, and the control server must never be root. So this does the one thing that needs
# it and hands the open socket to PROGRAM, which takes this one's place. HAFA_CONTROL_DOOR says which one it is, or `none`.
# It reads no file and no setting of the page's account. What it's told comes from the job, which only root can change.
#
# When the port can't be opened, the page still starts, and is on its old port alone. When this can't give up being root,
# nothing starts at all.
use strict;
use warnings;
use Fcntl qw(F_SETFD);
use POSIX ();
use Socket qw(PF_INET SOCK_STREAM SOL_SOCKET SO_REUSEADDR inet_aton sockaddr_in);

$| = 1;
my ($account, $interface, @program) = @ARGV;
die "open-door.pl ACCOUNT [INTERFACE PROGRAM ARGUMENTS...]\n" if !defined $account || (@ARGV > 1 && !@program);
die "open-door.pl is for root.\n" if !is_root();

my $door = @program ? open_door($interface) : undef;
become($account);
exit 0 if !@program;
$ENV{HAFA_CONTROL_DOOR} = $door ? fileno $door : 'none';
exec { $program[0] } @program or die "openDoorFailed: $program[0] can't be started.\n";

sub is_root { return $> == 0 && $< == 0 }
sub port { return 443 }

sub home_address {
  my ($name) = @_;
  open my $said, '-|', '/usr/sbin/ipconfig', 'getifaddr', $name or return undef;
  my $address = <$said>;
  close $said;
  return defined $address && $address =~ /^(\d{1,3}(?:\.\d{1,3}){3})$/ ? $1 : undef;
}

sub open_door {
  my $address = home_address(@_);
  return without_door('this Mac has no home address yet') if !defined $address;
  socket my $socket, PF_INET, SOCK_STREAM, 0 or return without_door("$!");
  setsockopt $socket, SOL_SOCKET, SO_REUSEADDR, 1;
  bind $socket, sockaddr_in(port(), inet_aton($address)) or return without_door("$!");
  # The server takes one digit. Perl marks every file it opens to be closed when another program starts.
  return without_door('too many open files') if fileno $socket < 3 || fileno $socket > 9;
  fcntl $socket, F_SETFD, 0 or return without_door("$!");
  return $socket;
}

sub without_door {
  my ($why) = @_;
  print STDERR 'openDoorUnavailable: port ' . port() . " can't be opened ($why). The control page starts without it.\n";
  return undef;
}

# The account's own group and every group that lists it, as launchd gives them to a job with a user name.
sub groups_of {
  my ($name, $own) = @_;
  my %groups = ($own => 1);
  while (my ($group, undef, $id, $members) = getgrent) {
    $groups{$id} = 1 if grep { $_ eq $name } split ' ', $members;
  }
  endgrent;
  return ($own, sort { $a <=> $b } grep { $_ != $own } keys %groups);
}

sub become {
  my ($name) = @_;
  my ($found, undef, $uid, $gid) = getpwnam $name;
  die "openDoorFailed: there's no account $name.\n" if !defined $found;
  die "openDoorFailed: $name is root.\n" if $uid == 0 || $gid == 0;
  # The groups first, because only root may set them. Then all three of each number, so there's no way back.
  # On a Mac, asking for the groups afterwards gives the ones in the directory, not the ones this process has. So the
  # answer to setting them is what counts.
  $! = 0;
  $) = join ' ', $gid, groups_of($name, $gid);
  die "openDoorFailed: the groups of $name couldn't be taken on ($!).\n" if $!;
  POSIX::setgid($gid);
  POSIX::setuid($uid);
  die "openDoorFailed: $name couldn't be taken on.\n" if !is_only($uid, $gid);
  # Every way back has to be shut. Each of these works for root.
  for my $back (sub { POSIX::setuid(0) }, sub { $> = 0 }, sub { $< = 0 }, sub { POSIX::setgid(0) }) {
    $back->();
    die "openDoorFailed: this can still be root.\n" if !is_only($uid, $gid);
  }
  @ENV{qw(USER LOGNAME HOME)} = ($name, $name, '/var/empty');
  return;
}

sub is_only {
  my ($uid, $gid) = @_;
  my ($real) = split ' ', "$(";
  my ($effective) = split ' ', "$)";
  return $< == $uid && $> == $uid && $real == $gid && $effective == $gid;
}
