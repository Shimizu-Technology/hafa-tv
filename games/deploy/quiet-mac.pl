#!/usr/bin/perl
# Lets the programs of one account run in the Mac's background while the games are open on the TV. A game is drawn and turned
# into a video on this Mac, and other work on it takes that away. In the background a program gets the small cores and waits for
# the disk, and that's all: nothing is stopped or started again. At all other times every program is as it was. Only root can
# do this to programs of somebody else, so launchd runs it as root. 'install-games.sh quiet' puts it in place.
#
# It hears what quiet-radio.sh hears and nothing else: the file `tv-open`, its owner and its age. Two settings say whom:
#
#   GAMES_SLOW_ACCOUNT=agent       that account and no other. Without it nothing is touched
#   GAMES_SLOW_LEVEL=all           every program of that account. With `busy` only those that use much of the processor, once
#                                  they do, and what they start
#
#   quiet-mac.pl keep    for launchd: looks at the file every two seconds and at the programs every four, until it's stopped
#   quiet-mac.pl back    puts back what a `keep` that's gone left slow
#
# macOS keeps one bit for "somebody put this program in the background". What a program does to itself is another one, so it
# isn't lost. A new program has the bit of the one that started it. That's why most are caught before they begin, and why a
# program of another account can have it from us: it's taken off again at the next look.
#
# What had the bit before us keeps it. Which those are, and whom we gave it to, is written down before the first one is
# touched, in a folder only root can enter. The note goes when everything is back, so whoever comes next finishes it, however
# the one before ended. Every program is known by its number and its start in microseconds, and a number that was used again is
# another program. A restart of the Mac ends it all by itself.
#
# When anything isn't clear, nothing is slow. The log has counts, never what the programs are.
use strict;
use warnings;
use Fcntl qw(:DEFAULT :flock :mode);
use Time::HiRes ();

our $ROOT = $ENV{HAFA_TEST_ROOT} // '';
our $ACCOUNT = 'agent';
our $EVERY = 2;
our $LONGEST = 60;   # Seconds. The game server says it again every 15 (games/tv-open.mjs).
our $BUSY = 0.2;     # Of one core, between two looks.
our $INSTALL = "$ROOT/private/var/db/hafa-games-install";
our $NOTE = "$INSTALL/quiet-mac";
our $OPEN = "$ROOT/Library/Application Support/HafaTVShared/games-control/tv-open";
our %LEVELS = map { $_ => 1 } qw(all busy);

# ---- What macOS is asked and told. The tests have another Mac here.

package Mac;

use constant { PROC_INFO => 336, SYSCTL => 202, BACKGROUND => 0x1000, EXTERNAL_BACKGROUND => 0x10000 };

sub programs {
    my $numbers = "\0" x 80_000;
    my $size = syscall(PROC_INFO, 1, 1, 0, 0, $numbers, length $numbers);
    return $size > 0 ? grep { $_ } unpack 'L*', substr $numbers, 0, $size : ();
}

sub program { # struct proc_taskallinfo, without what the tasks are called.
    my ($pid) = @_;
    my $info = "\0" x 232;
    return if syscall(PROC_INFO, 2, $pid, 2, 0, $info, 232) != 232;
    my ($flags, $number, $parent, $uid, $real) = (unpack 'L8', $info)[0, 3, 4, 5, 7];
    my ($seconds, $micro) = unpack 'QQ', substr $info, 120, 16;
    my ($user, $system) = unpack 'QQ', substr $info, 152, 16;
    return { pid => $number, parent => $parent, uid => $uid, real => $real, start => "$seconds.$micro",
        slow => $flags & EXTERNAL_BACKGROUND ? 1 : 0, used => $user + $system };
}

sub path {
    my ($pid) = @_;
    my $path = "\0" x 4096;
    return '' if syscall(PROC_INFO, 2, $pid, 11, 0, $path, 4096) < 0;
    return unpack 'Z*', $path;
}

my $words = "\0" x 1_048_576;
sub words { # What it was started with.
    my ($pid) = @_;
    my $which = pack 'l3', 1, 49, $pid;
    my $size = pack 'Q', length $words;
    return () if syscall(SYSCTL, $which, 3, $words, $size, 0, 0) < 0;
    my $text = substr $words, 0, unpack 'Q', $size;
    return () if length $text < 5;
    my $count = unpack 'l', $text;
    $text = substr $text, 4;
    $text =~ s/^[^\0]*\0+//; # The program itself.
    my @all = split /\0/, $text, $count + 1;
    return @all > $count ? @all[0 .. $count - 1] : @all;
}

sub slow { my ($pid, $yes) = @_; return setpriority 4, $pid, $yes ? BACKGROUND : 0 } # PRIO_DARWIN_PROCESS
sub account { my ($name) = @_; return (getpwnam $name)[2] }
sub ticks { my $ticks = `/usr/sbin/sysctl -n hw.tbfrequency 2>/dev/null` || 0; return $ticks > 0 ? $ticks : 1e9 } # A second, as in `used`.
sub pause { my ($seconds) = @_; select undef, undef, undef, $seconds }

package main;

# ---- Small things

my $told = '';
sub say_it { my @t = gmtime; printf STDERR "%04d-%02d-%02dT%02d:%02d:%02dZ %s\n", $t[5] + 1900, $t[4] + 1, @t[3, 2, 1, 0], $_[0] }
sub say_once { say_it($_[0]) unless $told eq $_[0]; $told = $_[0] } # Not every two seconds.

sub settings {
    my %given;
    open my $file, '<', "$INSTALL/config" or return {};
    while (<$file>) { $given{$1} = $2 if /^(GAMES_UID|GAMES_SLOW_ACCOUNT|GAMES_SLOW_LEVEL)=(.*)$/ }
    return \%given;
}

# What to do now: whose programs, and how many of them. If nothing, why.
sub wanted {
    my @file = lstat $OPEN or return { why => 'gamesClosed' }; # A link isn't followed.
    my $given = settings();
    return { why => 'notClear' } unless S_ISREG($file[2]) && ($given->{GAMES_UID} // '') =~ /^[0-9]+$/ && $file[4] == $given->{GAMES_UID};
    my $age = time - $file[9];
    return { why => 'gamesSilent' } if $age > $LONGEST || $age < -5;
    my $name = $given->{GAMES_SLOW_ACCOUNT} // '';
    return { why => 'noAccount' } if $name eq '';
    return { why => 'notThatAccount' } if $name ne $ACCOUNT;
    my $uid = Mac::account($name);
    return { why => 'unknownAccount' } unless defined $uid;
    return { why => 'notThatAccount' } if $uid < 500; # Root, or a service.
    my $level = $given->{GAMES_SLOW_LEVEL} || 'all';
    return { why => 'notClear' } unless $LEVELS{$level};
    return { uid => $uid, level => $level };
}

# ---- Looking

my $hold;       # While something is slow: { uid, level, before, ours }, the last two by program. It's what the note says.
my %kind;       # By program and path: is it one that's never slowed.
my ($used, $ticks) = ({});

sub key { return "$_[0]{pid} $_[0]{start}" }

sub look { my %all; for (Mac::programs()) { my $one = Mac::program($_) or next; $all{ $one->{pid} } = $one } return \%all }

# Part of macOS or of a simulated phone. The tools in /bin and /usr/bin aren't: there they're an agent's.
sub is_system { return $_[0] eq '' || $_[0] =~ m{^(?:/System/|/usr/libexec/|/usr/sbin/|/sbin/|/Library/Apple/|/Library/Developer/(?:CoreSimulator|PrivateFrameworks)/)} }

sub is_kept_out { # macOS, and the TV's own helper, which runs as the same account, with what that started.
    my ($one, $all) = @_;
    for (my $up = 0; $one && $one->{pid} > 1 && $up < 50; $up++) {
        my $path = $one->{path} //= Mac::path($one->{pid});
        $one->{kind} //= $kind{ key($one) . " $path" } //= do {
            my (undef, @words) = Mac::words($one->{pid});
            my ($script) = grep { !/^-/ } @words;
            (grep { defined && m{^\S*/hafa-tv-home/} } $path, $script) ? 'tv' : is_system($path) ? 'system' : 'other';
        };
        return 1 if $one->{kind} eq 'tv' || (!$up && $one->{kind} eq 'system');
        $one = $all->{ $one->{parent} };
    }
    return 0;
}

# Whom a slow program has it from: 1 is us.
sub is_ours {
    my ($one, $all, $depth) = (@_, 0);
    my $key = key($one);
    return 1 if $hold->{ours}{$key};
    return 0 if $hold->{before}{$key} || !$one->{slow};
    return $one->{is_ours} //= do {
        my $parent = $one->{parent} > 1 ? $all->{ $one->{parent} } : undef;
        if ($parent && $depth < 50) { is_ours($parent, $all, $depth + 1) }
        # Nobody's left to ask. macOS does it to its own. Anybody else's had a parent that's gone, and better it's fast again.
        else { is_system($one->{path} //= Mac::path($one->{pid})) ? 0 : 1 }
    };
}

sub is_busy {
    my ($one) = @_;
    my $before = $used->{ key($one) };
    return defined $before && ($one->{used} - $before->[0]) / $ticks > $BUSY * ($one->{at} - $before->[1]);
}

# ---- The note

sub write_note {
    my $launchd = Mac::program(1) or return 0;
    my $text = "mac $launchd->{start}\nuid $hold->{uid}\nlevel $hold->{level}\n";
    for my $who (qw(before ours)) { $text .= "$who $_\n" for sort keys %{ $hold->{$who} } }
    return 1 if ($hold->{written} // '') eq $text;
    unlink "$NOTE.new";
    sysopen my $file, "$NOTE.new", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600 or return 0;
    return 0 unless print({$file} $text) && close $file && rename "$NOTE.new", $NOTE;
    $hold->{written} = $text;
    return 1;
}

sub read_note {
    open my $file, '<', $NOTE or return;
    my $launchd = Mac::program(1);
    my ($is_now, %was) = (0, before => {}, ours => {});
    while (<$file>) {
        if (/^mac (\S+)$/) { $is_now = $launchd && $1 eq $launchd->{start} }
        elsif (/^(uid|level) (\w+)$/) { $was{$1} = $2 }
        elsif (/^(before|ours) ([0-9]+ [0-9.]+)$/) { $was{$1}{$2} = 1 }
    }
    close $file;
    return unlink $NOTE unless $is_now; # The Mac was restarted since.
    $hold = { uid => -1, level => '', %was, most => 0, since => time, cost => cost() };
}

# ---- Slow, and back

sub cost { my @t = times; return $t[0] + $t[1] + $t[2] + $t[3] }

sub turn { # Only the very program that was looked at.
    my ($one, $yes) = @_;
    my $now = Mac::program($one->{pid});
    return 1 unless $now && $now->{start} eq $one->{start} && $now->{uid} == $one->{uid};
    Mac::slow($one->{pid}, $yes);
    my $after = Mac::program($one->{pid});
    return !$after || $after->{start} ne $one->{start} || $after->{slow} == $yes;
}

sub hold_slow {
    my ($want) = @_;
    my $all = look();
    my $is_first = !$hold;
    if ($is_first) {
        $hold = { %$want, before => { map { key($_) => 1 } grep { $_->{slow} } values %$all }, ours => {}, most => 0, since => time, cost => cost() };
        $used = {};
    }
    my (@slow, @free, %before, %ours, %now);
    my $is_all = $hold->{level} eq 'all';
    $ticks //= Mac::ticks() unless $is_all;
    my $at = Time::HiRes::time();
    for my $one (values %$all) {
        $one->{at} = $at;
        my $key = key($one);
        my $is_theirs = $one->{uid} == $hold->{uid} && $one->{real} == $hold->{uid};
        $now{$key} = [$one->{used}, $at] if $is_theirs && !$is_all;
        my $from_us = $one->{slow} && is_ours($one, $all);
        if ($one->{slow} && !$from_us) { $before{$key} = 1; next }
        my $ok = $is_theirs && $one->{pid} != $$ && !is_kept_out($one, $all);
        if ($ok && !$one->{slow} && !$is_all && !$hold->{ours}{$key} && !is_busy($one)) { next }
        if ($ok) { $ours{$key} = 1; push @slow, $one unless $one->{slow} }
        elsif ($from_us) { $ours{$key} = 1; push @free, $one }
    }
    $used = \%now;
    %kind = map { key($_) . " $_->{path}" => $_->{kind} } grep { $_->{kind} } values %$all;
    @$hold{qw(before ours)} = (\%before, \%ours);
    unless (write_note()) { # Then no more than what's in the last one.
        say_once('quietLeftAlone:reason=noNote');
        $hold = undef if $is_first;
        return;
    }
    my $failed = grep { !turn($_, 1) } @slow;
    $failed += grep { !turn($_, 0) } @free;
    my $count = keys(%ours) - @free;
    $hold->{most} = $count if $count > $hold->{most};
    if ($is_first || $hold->{is_found}) { $told = ''; delete $hold->{is_found}; say_it("quietOn:reason=gamesOpen:level=$hold->{level}:programs=$count:before=" . keys %before) }
    say_once('quietFailed') if $failed;
}

sub put_back { # REASON
    my ($why) = @_;
    return 1 unless $hold;
    my ($clean, %back) = (0);
    for (1 .. 20) { # One that's just being started isn't in the list yet, and one that's just becoming another program can get it back.
        my $all = look();
        my @ours = grep { $_->{slow} && is_ours($_, $all) } values %$all;
        $back{ key($_) } = $hold->{ours}{ key($_) } = 1 for @ours;
        turn($_, 0) for @ours;
        $clean = @ours ? 0 : $clean + 1;
        last if $clean == 2;
        Mac::pause(0.1);
    }
    unless ($clean == 2 && (unlink($NOTE) || !lstat $NOTE)) { say_once('quietOffFailed'); return 0 } # The note stays, so it's tried again.
    $told = '';
    say_it(sprintf 'quietOff:reason=%s:programs=%d:most=%d:seconds=%d:own=%dms', $why, scalar(keys %back), $hold->{most}, time - $hold->{since}, 1000 * (cost() - $hold->{cost}));
    ($hold, $used, %kind) = (undef, {});
    return 1;
}

# ---- Command line

sub main {
    my $what = $ARGV[0] // '';
    if (@ARGV != 1 || $what !~ /^(?:keep|back)$/) { print STDERR "quiet-mac.pl keep | back\n"; return 2 }
    umask 077;
    chdir '/';
    # The system lets go of the lock when this program is gone, however that ended.
    sysopen my $lock, "$INSTALL/quiet-lock", O_RDWR | O_CREAT | O_NOFOLLOW, 0600 or do { say_it('quietLeftAlone:reason=noFolder'); return 1 };
    for (my $left = 50; !flock $lock, LOCK_EX | LOCK_NB; $left--) {
        unless ($left) { say_it('quietLeftAlone:reason=anotherOne'); return 1 }
        Mac::pause(0.1);
    }
    my $me = Mac::program($$); # Another macOS may count otherwise.
    unless ($me && $me->{pid} == $$ && $me->{parent} == getppid && $me->{uid} == $> && Mac::program(1)) { say_it('quietLeftAlone:reason=notThisMac'); return 1 }
    read_note();
    my $is_over = 0;
    $SIG{$_} = sub { $is_over = 1 } for qw(INT TERM HUP);
    if ($what eq 'keep') {
        say_it('quietHelperStarted');
        $hold->{is_found} = 1 if $hold;
        until ($is_over) {
            my $want = wanted();
            if ($want->{why}) {
                if ($hold) { put_back($want->{why}) }
                elsif ($want->{why} eq 'gamesClosed') { $told = '' }
                else { say_once("quietLeftAlone:reason=$want->{why}") }
            }
            # Another level begins from where everything was.
            elsif ($hold && ($hold->{uid} ne $want->{uid} || $hold->{level} ne $want->{level})) { hold_slow($want) if put_back('newSetting') }
            # Looking at every program is the work here, and a new one mostly is slow from the start: every second time is enough.
            elsif (!$hold || !$hold->{has_looked} || ++$hold->{rests} % 2 == 0) { hold_slow($want); $hold->{has_looked} = 1 if $hold }
            Mac::pause($EVERY) unless $is_over;
        }
    }
    my $why = $what eq 'keep' ? 'helperStopped' : 'byHand';
    for (1 .. 5) { return $what eq 'keep' ? 143 : 0 if put_back($why); Mac::pause(1) }
    return 1;
}

unless (caller) {
    if ($> == 0) { exit 2 if $ROOT ne '' } # For tests only.
    elsif ($ROOT eq '' || !-e "$ROOT/fakes/mac.pl") { print STDERR "quiet-mac.pl is for root.\n"; exit 2 }
    else { no warnings 'redefine'; defined do "$ROOT/fakes/mac.pl" or die $@ || $! }
    exit main();
}
1;
