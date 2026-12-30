# What travels with Postgres

The desktop app carries Postgres and the libraries it asks for. These are their licenses, as each project
publishes them.

| Piece                                                                        | License           | Its code                                 |
| ---------------------------------------------------------------------------- | ----------------- | ---------------------------------------- |
| PostgreSQL 16                                                                | PostgreSQL        | <https://www.postgresql.org/ftp/source/> |
| OpenSSL 3.5                                                                  | Apache 2.0        | <https://openssl-library.org/source/>    |
| MIT Kerberos 1.22 (`libkrb5`, `libgssapi_krb5`, `libk5crypto`, `libcom_err`) | MIT and others    | <https://web.mit.edu/kerberos/dist/>     |
| ICU 68                                                                       | ICU               | <https://github.com/unicode-org/icu>     |
| GNU libiconv                                                                 | LGPL 2.1 or later | <https://ftp.gnu.org/pub/gnu/libiconv/>  |
| libxml2                                                                      | MIT               | <https://gitlab.gnome.org/GNOME/libxml2> |
| zlib                                                                         | zlib              | <https://zlib.net>                       |
| Zstandard 1.5                                                                | BSD               | <https://github.com/facebook/zstd>       |
| LZ4 1.11                                                                     | BSD               | <https://github.com/lz4/lz4>             |

libiconv goes apart from the rest, in `postgres/lib/libiconv.2.dylib`: it can be replaced by another build
of the same library.

The programs come from the packages of [embedded-postgres](https://github.com/leinelissen/embedded-postgres),
which builds them without changing their code. Node.js travels with its own license.
