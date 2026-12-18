import ast
import io
import json
import re
import sys
import tokenize

import tomlkit
import tree_sitter_bash
import tree_sitter_javascript
import tree_sitter_python
import tree_sitter_toml
import tree_sitter_typescript
from gherkin.parser import Parser as Gherkin
from sqlfluff.core import Lexer
from tree_sitter import Language, Parser
from unidiff import PatchSet

bash = Parser(Language(tree_sitter_bash.language()))
python = Parser(Language(tree_sitter_python.language()))
toml = Parser(Language(tree_sitter_toml.language()))
javascript = Parser(Language(tree_sitter_javascript.language()))
typescript = Parser(Language(tree_sitter_typescript.language_typescript()))
tsx = Parser(Language(tree_sitter_typescript.language_tsx()))
sql = Lexer(dialect="postgres")
issues = []
embedded_javascript = []


def report(row, column, value="", category="comment"):
    if re.search(
        r"noqa|ignore|fmt:\s*off|pragma|disable|shellcheck|skip-file", value, re.I
    ):
        category = "suppression"
    issues.append(
        [
            path,
            row + offset,
            column + (indent if row == 1 or path.endswith((".yml", ".yaml")) else 0),
            category,
        ]
    )


def javascript_fragment(source, row, column):
    embedded_javascript.append(
        [
            path,
            source,
            row + offset,
            column + (indent if row == 1 or path.endswith((".yaml", ".yml")) else 0),
        ]
    )


def nodes(root):
    yield root
    for child in root.named_children:
        yield from nodes(child)


def sql_comments(source):
    tokens, errors = sql.lex(source)
    if errors:
        raise ValueError("SQL lexer failure")
    position = 0
    words = []
    for token in tokens:
        value = token.raw
        if token.is_comment:
            yield position, value
        elif token.is_type("unlexable"):
            raise ValueError("SQL lexer failure")
        else:
            delimiter = re.match(r"\$(?:[A-Za-z_][\w]*)?\$", value)
            executable = words and (
                words[0] == "DO"
                or (
                    words[-1] == "AS"
                    and "CREATE" in words
                    and ("FUNCTION" in words or "PROCEDURE" in words)
                )
            )
            if delimiter and executable:
                width = len(delimiter.group())
                for index, comment in sql_comments(value[width:-width]):
                    yield position + width + index, comment
            elif (
                executable
                and re.match(r"(?i)(?:e|u&)?'", value)
                and value.endswith("'")
            ):
                body = []
                positions = []
                index = value.index("'") + 1
                escape = value[: index - 1].lower()
                while index < len(value) - 1:
                    positions.append(index)
                    current = value[index]
                    if value[index : index + 2] == "''":
                        body.append("'")
                        index += 2
                    elif current == "\\" and escape == "e":
                        index += 1
                        code = value[index]
                        numeric = re.match(
                            r"(?:[0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})",
                            value[index:],
                        )
                        if numeric:
                            digits = numeric.group()
                            body.append(
                                chr(
                                    int(digits, 8)
                                    if digits[0].isdigit()
                                    else int(digits[1:], 16)
                                )
                            )
                            index += len(digits)
                        else:
                            body.append(
                                {
                                    "n": "\n",
                                    "r": "\r",
                                    "t": "\t",
                                    "b": "\b",
                                    "f": "\f",
                                }.get(code, code)
                            )
                            index += 1
                    elif current == "\\" and escape == "u&":
                        numeric = re.match(
                            r"(?:\\[0-9a-fA-F]{4}|\\\+[0-9a-fA-F]{6})", value[index:]
                        )
                        if numeric:
                            digits = numeric.group()
                            body.append(chr(int(digits.lstrip("\\+"), 16)))
                            index += len(digits)
                        elif value[index : index + 2] == "\\\\":
                            body.append("\\")
                            index += 2
                        else:
                            raise ValueError("invalid Unicode SQL body")
                    else:
                        body.append(current)
                        index += 1
                for index, comment in sql_comments("".join(body)):
                    yield position + positions[index], comment
            if token.is_type("word"):
                words.append(value.upper())
            elif value == ";":
                words.clear()
        position += len(value)


def python_source(source, base=0, column_offset=0, shebangs=()):
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        row, col = token.start
        if token.type == tokenize.COMMENT and not (
            row == 1 and col == 0 and token.string in shebangs
        ):
            report(
                base + row, col + 1 + (column_offset if row == 1 else 0), token.string
            )
    for node in ast.walk(ast.parse(source)):
        if (
            isinstance(node, ast.Expr)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            report(
                base + node.lineno,
                node.col_offset + 1 + (column_offset if node.lineno == 1 else 0),
                category="docstring",
            )


def interpreter_command(command):
    if command is None:
        return "", []
    name = command.child_by_field_name("name")
    executable = name.text.decode().split("/")[-1] if name else ""
    args = command.children_by_field_name("argument")
    if executable in ("sudo", "env", "exec", "command", "timeout", "docker"):
        for index, arg in enumerate(args):
            candidate = arg.text.decode().split("/")[-1]
            if re.fullmatch(r"bash|sh|node|python(?:3(?:\.\d+)?)?", candidate):
                return candidate, args[index + 1 :]
    return executable, args


def shell(source, base=0, column_offset=0):
    source = (
        re.sub(r'^@test\s+"[^"\n]*"\s*\{', "test_case() {", source, flags=re.M)
        if path.endswith(".bats")
        else source
    )
    tree = bash.parse(source.encode())
    for node in nodes(tree.root_node):
        row, col = node.start_point
        if node.is_error or node.is_missing:
            report(
                base + row + 1,
                col + 1 + (column_offset if row == 0 else 0),
                category="invalid shell",
            )
        if node.type == "heredoc_body":
            redirect = node.parent
            statement = redirect.parent
            command = statement.child_by_field_name("body")
            interpreter, _ = interpreter_command(command)
            if node.text.startswith(b"#!") or interpreter in ("bash", "sh"):
                shell(node.text.decode(), base + row)
            elif re.fullmatch(r"python(?:3(?:\.\d+)?)?", interpreter):
                python_source(node.text.decode(), base + row)
            elif interpreter == "node":
                javascript_fragment(node.text.decode(), base + row + 1, 1)
        if node.type == "command":
            interpreter, args = interpreter_command(node)
            for flag, argument in zip(args, args[1:]):
                if flag.text not in (b"-c", b"-e", b"--eval") or argument.type not in (
                    "raw_string",
                    "string",
                ):
                    continue
                script = argument.text.decode()[1:-1]
                script_row, script_col = argument.start_point
                if interpreter in ("bash", "sh") and flag.text == b"-c":
                    shell(script, base + script_row, script_col + 1)
                elif (
                    re.fullmatch(r"python(?:3(?:\.\d+)?)?", interpreter)
                    and flag.text == b"-c"
                ):
                    python_source(script, base + script_row, script_col + 1)
                elif interpreter == "node" and flag.text in (b"-e", b"--eval"):
                    javascript_fragment(script, base + script_row + 1, script_col + 2)
                break
        if node.type == "comment":
            value = node.text.decode()
            if row == col == 0 and value in allowed:
                continue
            report(base + row + 1, col + 1 + (column_offset if row == 0 else 0), value)


def scan(kind, source):
    if kind == "shell":
        shell(source)
    elif kind == "py":
        python_source(source, shebangs=allowed)
    elif kind == "sql":
        for index, value in sql_comments(source):
            row = source.count("\n", 0, index) + 1
            column = index - source.rfind("\n", 0, index)
            report(row, column, value)
    elif kind == "feature":
        for item in Gherkin().parse(source)["comments"]:
            report(item["location"]["line"], item["text"].index("#") + 1, item["text"])
    elif kind == "toml":
        tomlkit.parse(source)
        tree = toml.parse(source.encode())
        if tree.root_node.has_error:
            raise ValueError("invalid TOML")
        for token in nodes(tree.root_node):
            if token.type == "comment":
                report(
                    token.start_point.row + 1,
                    token.start_point.column + 1,
                    token.text.decode(),
                )
    elif kind == "patch":
        patches = PatchSet(source)
        if not patches:
            raise ValueError("empty patch")
        parsers = {
            "py": python,
            "js": javascript,
            "mjs": javascript,
            "cjs": javascript,
            "jsx": javascript,
            "ts": typescript,
            "mts": typescript,
            "cts": typescript,
            "tsx": tsx,
        }
        for file in patches:
            extension = file.path.rsplit(".", 1)[-1]
            parser = parsers.get(extension)
            if parser is None or file.is_binary_file:
                raise ValueError("unsupported patch target")
            for hunk in file:
                for before in (True, False):
                    lines = [
                        line
                        for line in hunk
                        if line.is_context
                        or (line.is_removed if before else line.is_added)
                    ]
                    fragment = "".join(line.value for line in lines)
                    for token in nodes(parser.parse(fragment.encode()).root_node):
                        row, col = token.start_point
                        if token.type == "comment":
                            report(
                                lines[row].diff_line_no, col + 2, token.text.decode()
                            )
                        elif (
                            extension == "py"
                            and token.type == "expression_statement"
                            and token.named_children
                            and token.named_children[0].type == "string"
                        ):
                            report(
                                lines[row].diff_line_no, col + 2, category="docstring"
                            )
    else:
        raise ValueError


for path, kind, source, offset, indent, allowed in json.load(sys.stdin.buffer):
    try:
        scan(kind, source)
    except Exception as error:
        report(
            getattr(error, "lineno", None) or 1,
            getattr(error, "offset", None) or 1,
            category=f"invalid {kind} ({type(error).__name__})",
        )
print(
    json.dumps(
        {
            "issues": list(dict.fromkeys(tuple(issue) for issue in issues)),
            "embedded": embedded_javascript,
        }
    )
)
