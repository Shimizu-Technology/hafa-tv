#!/usr/bin/perl
# Puts the camera page's body model into the release this script is in. Root runs it, so it trusts nothing in the
# folder it takes the files from, which an ordinary user can write:
#
#   sudo /usr/bin/perl "$release/games/deploy/place-camera-model.pl" FOLDER
#
# It takes only the names in games/camera/model.sha256 of the release, follows no link, reads no more than the size
# given there, and writes the very bytes it checked. It's Perl because macOS has its own, which only the system can
# change, while Node may belong to an ordinary user. It fetches nothing.
use strict;
use warnings;
use Digest::SHA qw(sha256_hex);
use Fcntl qw(:DEFAULT :mode);
use File::Basename qw(dirname);
use Cwd qw(abs_path);

die "Usage: place-camera-model.pl FOLDER\n" unless @ARGV == 1;
my $from = $ARGV[0];
my $camera = dirname(dirname(abs_path($0))) . '/camera';
my $to = "$camera/files";
umask 022;

# Only this account may be able to change where the files go.
sub own_folder {
    my ($path) = @_;
    my @info = lstat $path or die "$path is missing. Nothing was changed.\n";
    die "$path isn't a folder that only this account can change. Nothing was changed.\n"
        unless S_ISDIR($info[2]) && $info[4] == $> && !($info[2] & 022);
}
own_folder($camera);
own_folder($to) if lstat $to;

my @files;
open(my $list, '<', "$camera/model.sha256") or die "$camera/model.sha256: $!. Nothing was changed.\n";
while (my $line = <$list>) {
    $line =~ /^([0-9a-f]{64})  ([0-9]{1,9})  ([A-Za-z0-9_][A-Za-z0-9_.-]*)$/ or die "model.sha256 has a line that's wrong. Nothing was changed.\n";
    push @files, { sum => $1, size => $2, name => $3 };
}
close $list;
die "model.sha256 is empty. Nothing was changed.\n" unless @files;

# All of them are read and checked before the first is written.
for my $file (@files) {
    my $wrong = "$file->{name} in $from isn't the file it should be. Nothing was changed.\n";
    sysopen(my $in, "$from/$file->{name}", O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or die $wrong;
    my @info = stat $in;
    die $wrong unless S_ISREG($info[2]) && $info[7] == $file->{size};
    binmode $in;
    my $bytes = '';
    while (length $bytes < $file->{size}) {
        my $read = sysread($in, $bytes, $file->{size} - length $bytes, length $bytes);
        die $wrong unless $read;
    }
    close $in;
    die $wrong unless sha256_hex($bytes) eq $file->{sum};
    $file->{bytes} = $bytes;
}

unless (lstat $to) { mkdir $to, 0755 or die "$to: $!\n" }
if ($> == 0) { chown 0, 0, $to or die "$to: $!\n" }
chmod 0755, $to or die "$to: $!\n";
for my $file (@files) {
    my $path = "$to/$file->{name}";
    unlink "$path.new";
    my $ok = eval {
        sysopen(my $out, "$path.new", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0644) or die "$!\n";
        binmode $out;
        my $done = 0;
        while ($done < $file->{size}) {
            my $wrote = syswrite($out, $file->{bytes}, $file->{size} - $done, $done);
            die "$!\n" unless $wrote;
            $done += $wrote;
        }
        if ($> == 0) { chown 0, 0, $out or die "$!\n" }
        chmod 0644, $out or die "$!\n";
        close $out or die "$!\n";
        rename "$path.new", $path or die "$!\n";
        1;
    };
    unless ($ok) { my $why = $@; unlink "$path.new"; die "$path: $why" }
}
print "OK: the camera page's model is in $to\n";
