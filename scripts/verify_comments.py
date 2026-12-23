import ast
import io
import json
import re
import sys
import tokenize
from collections.abc import Iterator, Sequence
from itertools import pairwise

import tomlkit
import tree_sitter_bash
import tree_sitter_javascript
import tree_sitter_python
import tree_sitter_toml
import tree_sitter_typescript
from gherkin.parser import Parser as Gherkin
from sqlfluff.core.parser.lexer import PyLexer
from tree_sitter import Language, Node, Parser
from unidiff import PatchSet

bash = Parser(Language(tree_sitter_bash.language()))
python = Parser(Language(tree_sitter_python.language()))
toml = Parser(Language(tree_sitter_toml.language()))
javascript = Parser(Language(tree_sitter_javascript.language()))
typescript = Parser(Language(tree_sitter_typescript.language_typescript()))
tsx = Parser(Language(tree_sitter_typescript.language_tsx()))
sql = PyLexer(dialect="postgres")
issues: list[list[str | int]] = []
embedded_javascript: list[list[str | int]] = []


def report(row: int, column: int, value: str = "", category: str = "comment") -> None:
    if re.search(
        r"noqa|ignore|fmt:\s*off|pragma|disable|shellcheck|skip-file", value, re.IGNORECASE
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


def javascript_fragment(source: str, row: int, column: int) -> None:
    embedded_javascript.append(
        [
            path,
            source,
            row + offset,
            column + (indent if row == 1 or path.endswith((".yaml", ".yml")) else 0),
        ]
    )


def node_text(node: Node) -> str:
    if node.text is None:
        raise ValueError("missing source text")
    return node.text.decode()


def nodes(root: Node) -> Iterator[Node]:
    yield root
    for child in root.named_children:
        yield from nodes(child)


def sql_comments(source: str) -> Iterator[tuple[int, str]]:
    tokens, errors = sql.lex(source)
    if errors:
        raise ValueError("SQL lexer failure")
    position = 0
    words = []
    for token in tokens:
        value = token.raw
        if getattr(token, "is_comment", False):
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
            elif executable and re.match(r"(?i)(?:e|u&)?'", value) and value.endswith("'"):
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
                                chr(int(digits, 8) if digits[0].isdigit() else int(digits[1:], 16))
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


FORBIDDEN_SYMBOLS = frozenset(
    {
        "Any",
        "filterwarnings",
        "simplefilter",
        "resetwarnings",
        "no_type_check",
        "no_type_check_decorator",
        "skip",
        "skipif",
        "xfail",
        "importorskip",
        "skipIf",
        "skipUnless",
        "SkipTest",
        "skipTest",
        "expectedFailure",
        "eval",
        "exec",
        "__import__",
        "cast",
    }
)
COLLECTION_HOOKS = frozenset(
    {
        "pytest_collection_modifyitems",
        "pytest_ignore_collect",
        "pytest_collect_file",
        "pytest_runtest_makereport",
        "pytest_pycollect_makeitem",
        "pytest_deselected",
        "collect_ignore",
        "collect_ignore_glob",
        "__test__",
    }
)


def unsafe_annotation(annotation: ast.expr) -> bool:
    for part in ast.walk(annotation):
        if (
            isinstance(part, ast.Constant)
            and isinstance(part.value, str)
            and re.search(r"\bAny\b|Callable\s*\[\s*\.{3}", part.value)
        ):
            return True
        if isinstance(part, ast.Subscript) and isinstance(part.slice, ast.Tuple):
            first = part.slice.elts[0] if part.slice.elts else None
            if isinstance(first, ast.Constant) and first.value is Ellipsis:
                return True
    return False


def bypasses_checks(node: ast.AST) -> bool:
    if isinstance(node, (ast.arg, ast.AnnAssign)) and node.annotation is not None:
        return unsafe_annotation(node.annotation)
    if isinstance(node, ast.With) and any(isinstance(stmt, ast.Raise) for stmt in node.body):
        return any(
            isinstance(item.context_expr, ast.Call)
            and isinstance(item.context_expr.func, ast.Attribute)
            and item.context_expr.func.attr == "raises"
            for item in node.items
        )
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        if node.value.id == "sys" and node.attr in {"modules", "path", "meta_path"}:
            return True
        if node.value.id == "warnings" and node.attr in {"filters", "showwarning"}:
            return True
    return False


def invalid_function(node: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    if node.returns is not None and unsafe_annotation(node.returns):
        return True
    if node.name.startswith("test_") and all(
        isinstance(stmt, (ast.Pass, ast.Return))
        or (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant))
        for stmt in node.body
    ):
        return True
    return node.name in COLLECTION_HOOKS


def python_escape(node: ast.AST) -> bool:
    if isinstance(node, ast.alias):
        return node.name in FORBIDDEN_SYMBOLS or node.name == "*"
    if isinstance(node, ast.Name):
        return node.id in FORBIDDEN_SYMBOLS or node.id in COLLECTION_HOOKS
    if isinstance(node, ast.Attribute):
        return node.attr in FORBIDDEN_SYMBOLS or node.attr in COLLECTION_HOOKS
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return invalid_function(node)
    if (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id in {"getattr", "setattr"}
        and len(node.args) > 1
    ):
        attribute = node.args[1]
        return isinstance(attribute, ast.Constant) and attribute.value in FORBIDDEN_SYMBOLS
    return False


def python_source(
    source: str, base: int = 0, column_offset: int = 0, shebangs: Sequence[str] = ()
) -> None:
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        row, col = token.start
        if token.type == tokenize.COMMENT and not (
            row == 1 and col == 0 and token.string in shebangs
        ):
            report(base + row, col + 1 + (column_offset if row == 1 else 0), token.string)
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Expr)
            and isinstance(node.value, (ast.JoinedStr, ast.Constant))
            and (
                isinstance(node.value, ast.JoinedStr) or isinstance(node.value.value, (str, bytes))
            )
        ):
            report(
                base + node.lineno,
                node.col_offset + 1 + (column_offset if node.lineno == 1 else 0),
                category="docstring",
            )
        if (python_escape(node) or bypasses_checks(node)) and isinstance(
            node, (ast.expr, ast.stmt, ast.alias, ast.arg)
        ):
            report(
                base + node.lineno,
                node.col_offset + 1 + (column_offset if node.lineno == 1 else 0),
                category="suppression",
            )
        if (
            isinstance(node, ast.Assert)
            and isinstance(node.test, ast.Constant)
            and node.test.value is not None
            and node.test.value
        ):
            report(base + node.lineno, node.col_offset + 1, category="vacuous assertion")


def interpreter_command(command: Node | None) -> tuple[str, list[Node]]:
    if command is None:
        return "", []
    name = command.child_by_field_name("name")
    executable = node_text(name).split("/")[-1] if name else ""
    args = command.children_by_field_name("argument")
    if executable in ("sudo", "env", "exec", "command", "timeout", "docker"):
        for index, arg in enumerate(args):
            candidate = node_text(arg).split("/")[-1]
            if re.fullmatch(r"bash|sh|node|python(?:3(?:\.\d+)?)?", candidate):
                return candidate, args[index + 1 :]
    return executable, args


def shell(source: str, base: int = 0, column_offset: int = 0) -> None:
    source = (
        re.sub(r'^@test\s+"[^"\n]*"\s*\{', "test_case() {", source, flags=re.MULTILINE)
        if path.endswith(".bats")
        else source
    )
    tree = bash.parse(source.encode())
    for node in nodes(tree.root_node):
        row, col = node.start_point
        if getattr(node, "is_error", False) or getattr(node, "is_missing", False):
            report(
                base + row + 1,
                col + 1 + (column_offset if row == 0 else 0),
                category="invalid shell",
            )
        if node.type == "heredoc_body":
            redirect = node.parent
            if redirect is None or redirect.parent is None:
                raise ValueError("invalid heredoc")
            statement = redirect.parent
            command = statement.child_by_field_name("body")
            interpreter, _ = interpreter_command(command)
            if node_text(node).startswith("#!") or interpreter in ("bash", "sh"):
                shell(node_text(node), base + row)
            elif re.fullmatch(r"python(?:3(?:\.\d+)?)?", interpreter):
                python_source(node_text(node), base + row)
            elif interpreter == "node":
                javascript_fragment(node_text(node), base + row + 1, 1)
        if node.type == "command":
            interpreter, args = interpreter_command(node)
            for flag, argument in pairwise(args):
                if flag.text not in (b"-c", b"-e", b"--eval") or argument.type not in (
                    "raw_string",
                    "string",
                ):
                    continue
                script = node_text(argument)[1:-1]
                script_row, script_col = argument.start_point
                if interpreter in ("bash", "sh") and flag.text == b"-c":
                    shell(script, base + script_row, script_col + 1)
                elif re.fullmatch(r"python(?:3(?:\.\d+)?)?", interpreter) and flag.text == b"-c":
                    python_source(script, base + script_row, script_col + 1)
                elif interpreter == "node" and flag.text in (b"-e", b"--eval"):
                    javascript_fragment(script, base + script_row + 1, script_col + 2)
                break
        if node.type == "comment":
            value = node_text(node)
            if row == col == 0 and value in allowed:
                continue
            report(base + row + 1, col + 1 + (column_offset if row == 0 else 0), value)


def scan(kind: str, source: str) -> None:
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
                    node_text(token),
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
            if parser is None or getattr(file, "is_binary_file", False):
                raise ValueError("unsupported patch target")
            for hunk in file:
                for before in (True, False):
                    wanted = {" ", "-"} if before else {" ", "+"}
                    lines = [line for line in hunk if line.line_type in wanted]
                    fragment = "".join(line.value for line in lines)
                    for token in nodes(parser.parse(fragment.encode()).root_node):
                        row, col = token.start_point
                        if token.type == "comment":
                            report(lines[row].diff_line_no, col + 2, node_text(token))
                        elif (
                            extension == "py"
                            and token.type == "expression_statement"
                            and token.named_children
                            and token.named_children[0].type == "string"
                        ):
                            report(lines[row].diff_line_no, col + 2, category="docstring")
    else:
        raise ValueError


for task in json.load(sys.stdin.buffer):
    path, kind, source, offset, indent, allowed = task
    try:
        scan(kind, source)
    except (SyntaxError, ValueError, tokenize.TokenError, UnicodeError) as error:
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
